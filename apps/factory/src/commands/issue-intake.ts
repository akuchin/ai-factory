import { WorkflowNotFoundError } from '@temporalio/common';
import { branchLabelPrefix, type Config, type RepoConfig } from '../config';
import type { Store } from '../db/store';
import { branchPatternMatches } from '../domain/branches';
import { type CommitMessage, taskPrefix } from '../domain/commit-message';
import { workflowIdFor } from '../domain/task';
import type { CodeHost } from '../github/code-host';
import { TRUSTED_ASSOCIATIONS } from '../github/github';
import { taskUrl } from '../task-repo';
import { cancelSignal } from '../temporal/signals';
import type { Tracker } from '../tracker/tracker';
import { errorMessage, log } from '../util';
import type { SignalClient } from './task-commands';
import type { WorkflowStarter } from './workflow-starter';

export const ISSUE_REFUSAL = 'AI Factory: the factory does not take this issue.';
export const ISSUE_TITLE_REFUSAL = 'AI Factory: the factory does not start this issue. The title has no task prefix.';

export const ISSUE_BRANCH_REFUSAL =
  'AI Factory: the factory does not start this issue. The target branch is not correct.';

type BranchDecision = { ok: true; branch: string | null } | { ok: false; reason: string };

interface Refusal {
  marker: string;
  name: 'refusal' | 'branch' | 'title';
  log: string;
  comment: string;
}

const authorRefusal = (author: string): Refusal => ({
  marker: ISSUE_REFUSAL,
  name: 'refusal',
  log: `the factory does not take the issue of ${author}. It takes only issues of ${TRUSTED_ASSOCIATIONS.join(', ')}.`,
  comment:
    ` The author \`${author}\` is not an owner, a member, or a collaborator of the repository. ` +
    'A person with access can write the task in a new issue and add the label to it.',
});

const branchRefusal = (repo: RepoConfig, reason: string): Refusal => ({
  marker: ISSUE_BRANCH_REFUSAL,
  name: 'branch',
  log: `${reason} The task does not start.`,
  comment:
    `\n\n${reason} The permitted branches are: ` +
    `${['the default branch', ...repo.branches.map((b) => `\`${b}\``)].join(', ')}. ` +
    'Change the branch label (or the Jira branch field) of the issue. The factory starts the task at the next poll.',
});

const titleRefusal = (pattern: string): Refusal => ({
  marker: ISSUE_TITLE_REFUSAL,
  name: 'title',
  log: 'the title has no task prefix that matches the commit message pattern. The task does not start.',
  comment:
    '\n\nThe repository needs a task prefix in each commit message. ' +
    `The commit message pattern is:\n\n\`\`\`\n${pattern}\n\`\`\`\n\n` +
    'Change the title so that it starts with a task prefix, for example `TECH Fix the login`, ' +
    '`[CI] Fix the login`, or `ABC-12 Fix the login`. The factory starts the task at the next poll.',
});

const refusalId = (repo: RepoConfig, key: string, marker: string) => `${repo.repo}#${key} ${marker}`;

export interface IssueIntakeDeps {
  store: {
    tasks: Pick<
      Store['tasks'],
      | 'syncLabelPresence'
      | 'tasksWithoutPr'
      | 'startedTaskExists'
      | 'ensureTask'
      | 'setLabeledAt'
      | 'setTargetBranch'
      | 'saveTaskSettings'
      | 'markWorkflowStarted'
    >;
  };
  tracker: Tracker;
  codeHost: Pick<CodeHost, 'defaultBranchReader' | 'branchExists'>;
  workflows: Pick<WorkflowStarter, 'startTask'>;
  temporal: SignalClient;
}

export class IssueIntake {
  private readonly refused = new Set<string>();
  private readonly cancelSignaled = new Set<number>();

  constructor(private readonly deps: IssueIntakeDeps) {}

  async poll(repo: RepoConfig, config: Config): Promise<void> {
    const labelPrefix = branchLabelPrefix(config, repo);
    const issues = await this.deps.tracker.triggeredIssues({ ...repo, branchLabelPrefix: labelPrefix });
    const kind = repo.jira ? 'jira' : 'github';
    const keys = issues.map((i) => i.key);
    await this.deps.store.tasks.syncLabelPresence(repo.repo, kind, keys);
    await this.cancelMovedOut(repo, kind, keys);
    for (const { author, trusted, branchValues, ...issue } of issues) {
      if (!trusted) {
        await this.refuseOnce(repo, issue.key, authorRefusal(author));
        continue;
      }
      const { pattern } = repo.commitMessage;
      const prefix = pattern === undefined ? null : taskPrefix(issue, pattern);
      if (pattern !== undefined && prefix === null) {
        await this.refuseOnce(repo, issue.key, titleRefusal(pattern));
        continue;
      }
      const commitMessage: CommitMessage | null = pattern !== undefined && prefix !== null ? { pattern, prefix } : null;
      let target: string | null | undefined;
      if (!(await this.deps.store.tasks.startedTaskExists(repo.repo, issue.tracker, issue.key))) {
        const decision = await this.decideBranch(repo, branchValues);
        if (!decision.ok) {
          await this.refuseOnce(repo, issue.key, branchRefusal(repo, decision.reason));
          continue;
        }
        this.refused.delete(refusalId(repo, issue.key, ISSUE_BRANCH_REFUSAL));
        target = decision.branch;
      }
      const workflowId = workflowIdFor({ repo: repo.repo, tracker: issue.tracker, key: issue.key });
      const task = await this.deps.store.tasks.ensureTask(repo.repo, issue, workflowId, 'task', repo.branchPrefix);
      if (!task.labeledAt) await this.readLabelTime(repo, issue.key, task);
      if (task.workflowStarted) continue;
      if (target !== undefined) await this.deps.store.tasks.setTargetBranch(task.id, target);
      await this.deps.store.tasks.saveTaskSettings(task.id, {
        githubWrite: config.github.write,
        gitAuthor: repo.gitAuthor ?? config.gitAuthor,
        commitMessage,
      });
      const { started } = await this.deps.workflows.startTask(workflowId, { taskId: task.id });
      if (started) log('poller', `Started task ${task.id} for ${repo.repo}#${issue.key}`);
      await this.deps.store.tasks.markWorkflowStarted(task.id);
      await this.linkTask(repo, config, task.id, issue);
    }
  }

  private async linkTask(
    repo: RepoConfig,
    config: Config,
    taskId: number,
    issue: { key: string; title: string },
  ): Promise<void> {
    const tracker = this.deps.tracker.withWrite(config.github.write);
    if (!tracker.write) return;
    try {
      await tracker.linkTask(repo, issue.key, taskUrl(config, taskId), `AI Factory task: ${issue.title}`);
    } catch (err) {
      log('poller', `${repo.repo}#${issue.key}: cannot add the task link: ${errorMessage(err)}`);
    }
  }

  private async cancelMovedOut(repo: RepoConfig, kind: 'jira' | 'github', triggeredKeys: string[]): Promise<void> {
    for (const task of await this.deps.store.tasks.tasksWithoutPr(repo.repo, kind, triggeredKeys)) {
      if (this.cancelSignaled.has(task.id)) continue;
      try {
        if (!(await this.deps.tracker.movedOutByPerson(repo, task.key, task.since))) continue;
        this.cancelSignaled.add(task.id);
        await this.deps.temporal.workflow.getHandle(task.workflowId).signal(cancelSignal);
        log(
          'poller',
          `${repo.repo}#${task.key}: a person moved the issue out of the start status. Task ${task.id} is cancelled.`,
        );
      } catch (err) {
        if (err instanceof WorkflowNotFoundError) {
          log(
            'poller',
            `Task ${task.id} has no running workflow. The move of ${repo.repo}#${task.key} cancels nothing.`,
          );
        } else {
          log('poller', `${repo.repo}#${task.key}: cannot check the move of the issue: ${errorMessage(err)}`);
        }
      }
    }
  }

  private async refuseOnce(repo: RepoConfig, key: string, refusal: Refusal): Promise<void> {
    const id = refusalId(repo, key, refusal.marker);
    if (this.refused.has(id)) return;
    this.refused.add(id);
    log('poller', `${repo.repo}#${key}: ${refusal.log}`);
    if (!this.deps.tracker.write) return;
    try {
      const issue = await this.deps.tracker.issueSnapshot(repo, key);
      if (issue.comments.some((c) => c.body.startsWith(refusal.marker))) return;
      await this.deps.tracker.comment(repo, key, `${refusal.marker}${refusal.comment}`);
    } catch (err) {
      log('poller', `${repo.repo}#${key}: cannot write the ${refusal.name} comment: ${errorMessage(err)}`);
    }
  }

  private async decideBranch(repo: RepoConfig, values: string[]): Promise<BranchDecision> {
    if (values.length === 0) return { ok: true, branch: null };
    if (values.length > 1) {
      return {
        ok: false,
        reason: `The issue has ${values.length} branch labels: ${values.map((v) => `\`${v}\``).join(', ')}. Keep only one.`,
      };
    }
    const [value] = values as [string];
    const { branch: defaultBranch } = await this.deps.codeHost.defaultBranchReader(repo);
    if (value === defaultBranch) return { ok: true, branch: null };
    if (!branchPatternMatches(repo.branches, value)) {
      return { ok: false, reason: `The branch \`${value}\` is not permitted.` };
    }
    if (!(await this.deps.codeHost.branchExists(repo, value))) {
      return { ok: false, reason: `The branch \`${value}\` does not exist in ${repo.repo}.` };
    }
    return { ok: true, branch: value };
  }

  private async readLabelTime(repo: RepoConfig, issue: string, task: { id: number; createdAt: Date }): Promise<void> {
    try {
      const at = await this.deps.tracker.triggeredAt(repo, issue, task.createdAt);
      await this.deps.store.tasks.setLabeledAt(task.id, at ?? task.createdAt);
    } catch (err) {
      log('poller', `${repo.repo}#${issue}: cannot read the label time: ${errorMessage(err)}`);
    }
  }
}
