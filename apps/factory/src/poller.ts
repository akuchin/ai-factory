import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdReusePolicy,
  WorkflowNotFoundError,
  type Client,
} from '@temporalio/client';
import { resolvePipeline, TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import { branchLabelPrefix, type Config } from './config';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import { branchPatternMatches } from './domain/branches';
import { type CommitMessage, taskPrefix } from './domain/commit-message';
import { type FollowedPr, workflowIdFor } from './domain/task';
import type { Tracker } from './tracker/tracker';
import {
  type PrReview,
  type PullRequestEnd,
  type RepoSettings,
  TRUSTED_ASSOCIATIONS,
  trustedAuthor,
} from './github/github';
import type { CodeHost } from './github/code-host';
import type { PullRequestSource } from './github/pr-source';
import { leadSettings, taskUrl } from './temporal/deps';
import { publishStatus } from './temporal/status';
import { type PrEvent, cancelSignal, prEventSignal, resolveConflictSignal } from './temporal/signals';
import { taskWorkflow } from './temporal/workflows';
import { startReloadTimer } from './reload-timer';
import { errorMessage, log } from './util';

export const ISSUE_REFUSAL = 'AI Factory: the factory does not take this issue.';
export const ISSUE_TITLE_REFUSAL = 'AI Factory: the factory does not start this issue. The title has no task prefix.';

export const ISSUE_BRANCH_REFUSAL =
  'AI Factory: the factory does not start this issue. The target branch is not correct.';

type BranchDecision = { ok: true; branch: string | null } | { ok: false; reason: string };

export class Poller {
  private stopTimer: (() => void) | null = null;
  private running = false;
  private readonly noWorkflow = new Set<number>();
  private readonly untrusted = new Set<number>();
  private readonly refused = new Set<string>();
  private readonly titleRefused = new Set<string>();
  private readonly branchRefused = new Set<string>();
  private readonly cancelSignaled = new Set<number>();
  private readonly conflictSignaled = new Set<number>();
  private readonly checksSent = new Map<number, string>();

  constructor(
    private readonly holder: ConfigHolder,
    private readonly store: Store,
    private readonly tracker: Tracker,
    private readonly pullRequests: PullRequestSource,
    private readonly temporal: Client,
    private readonly codeHost: CodeHost,
  ) {}

  start(): void {
    const run = () => void this.pollAll().catch((err) => log('poller', errorMessage(err)));
    this.stop();
    run();
    this.stopTimer = startReloadTimer(this.holder, (c) => c.pollIntervalSeconds, run);
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }

  async pollAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const config = this.holder.current();
      for (const repo of config.repositories) {
        try {
          await this.pollRepo(repo, config);
          await this.store.setRepoPoll(repo.repo, null);
        } catch (err) {
          log('poller', `${repo.repo}: ${errorMessage(err)}`);
          await this.store
            .setRepoPoll(repo.repo, errorMessage(err))
            .catch((e) => log('poller', `${repo.repo}: cannot save the poll result: ${errorMessage(e)}`));
        }
        await this.followPrs(repo).catch((err) => log('poller', `${repo.repo}: PR follow-up: ${errorMessage(err)}`));
      }
    } finally {
      this.running = false;
    }
  }

  private async pollRepo(repo: Config['repositories'][number], config: Config): Promise<void> {
    const labelPrefix = branchLabelPrefix(config, repo);
    const issues = await this.tracker.triggeredIssues({ ...repo, branchLabelPrefix: labelPrefix });
    const kind = repo.jira ? 'jira' : 'github';
    const keys = issues.map((i) => i.key);
    await this.store.syncLabelPresence(repo.repo, kind, keys);
    await this.cancelMovedOut(repo, kind, keys);
    for (const { author, trusted, branchValues, ...issue } of issues) {
      if (!trusted) {
        await this.refuseIssue(repo, issue.key, author);
        continue;
      }
      const { pattern } = repo.commitMessage;
      const prefix = pattern === undefined ? null : taskPrefix(issue, pattern);
      if (pattern !== undefined && prefix === null) {
        await this.refuseTitle(repo, issue.key, pattern);
        continue;
      }
      const commitMessage: CommitMessage | null = pattern !== undefined && prefix !== null ? { pattern, prefix } : null;
      const id = `${repo.repo}#${issue.key}`;
      let target: string | null | undefined;
      if (!(await this.store.startedTaskExists(repo.repo, issue.tracker, issue.key))) {
        const decision = await this.decideBranch(repo, branchValues);
        if (!decision.ok) {
          await this.refuseBranch(repo, issue.key, decision.reason);
          continue;
        }
        this.branchRefused.delete(id);
        target = decision.branch;
      }
      const workflowId = workflowIdFor({ repo: repo.repo, tracker: issue.tracker, key: issue.key });
      const task = await this.store.ensureTask(repo.repo, issue, workflowId, 'task', repo.branchPrefix);
      if (!task.labeledAt) await this.readLabelTime(repo, issue.key, task);
      if (task.workflowStarted) continue;
      if (target !== undefined) await this.store.setTargetBranch(task.id, target);
      await this.store.saveTaskSettings(task.id, {
        githubWrite: config.github.write,
        gitAuthor: repo.gitAuthor ?? config.gitAuthor,
        commitMessage,
      });
      try {
        await this.temporal.workflow.start(taskWorkflow, {
          taskQueue: config.temporal.taskQueue,
          workflowId,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          args: [{ taskId: task.id }],
        });
        log('poller', `Started task ${task.id} for ${repo.repo}#${issue.key}`);
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      }
      await this.store.markWorkflowStarted(task.id);
      await this.linkTask(repo, config, task.id, issue);
    }
  }

  private async linkTask(
    repo: Config['repositories'][number],
    config: Config,
    taskId: number,
    issue: { key: string; title: string },
  ): Promise<void> {
    const tracker = this.tracker.withWrite(config.github.write);
    if (!tracker.write) return;
    try {
      await tracker.linkTask(repo, issue.key, taskUrl(config, taskId), `AI Factory task: ${issue.title}`);
    } catch (err) {
      log('poller', `${repo.repo}#${issue.key}: cannot add the task link: ${errorMessage(err)}`);
    }
  }

  private async cancelMovedOut(
    repo: Config['repositories'][number],
    kind: 'jira' | 'github',
    triggeredKeys: string[],
  ): Promise<void> {
    for (const task of await this.store.tasksWithoutPr(repo.repo, kind, triggeredKeys)) {
      if (this.cancelSignaled.has(task.id)) continue;
      try {
        if (!(await this.tracker.movedOutByPerson(repo, task.key, task.since))) continue;
        this.cancelSignaled.add(task.id);
        await this.temporal.workflow.getHandle(task.workflowId).signal(cancelSignal);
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

  private async refuseIssue(repo: Config['repositories'][number], key: string, author: string): Promise<void> {
    const id = `${repo.repo}#${key}`;
    if (this.refused.has(id)) return;
    this.refused.add(id);
    log(
      'poller',
      `${id}: the factory does not take the issue of ${author}. It takes only issues of ${TRUSTED_ASSOCIATIONS.join(', ')}.`,
    );
    if (!this.tracker.write) return;
    try {
      const issue = await this.tracker.issueSnapshot(repo, key);
      if (issue.comments.some((c) => c.body.startsWith(ISSUE_REFUSAL))) return;
      await this.tracker.comment(
        repo,
        key,
        `${ISSUE_REFUSAL} The author \`${author}\` is not an owner, a member, or a collaborator of the repository. ` +
          'A person with access can write the task in a new issue and add the label to it.',
      );
    } catch (err) {
      log('poller', `${id}: cannot write the refusal comment: ${errorMessage(err)}`);
    }
  }

  private async decideBranch(repo: Config['repositories'][number], values: string[]): Promise<BranchDecision> {
    if (values.length === 0) return { ok: true, branch: null };
    if (values.length > 1) {
      return {
        ok: false,
        reason: `The issue has ${values.length} branch labels: ${values.map((v) => `\`${v}\``).join(', ')}. Keep only one.`,
      };
    }
    const [value] = values as [string];
    const { branch: defaultBranch } = await this.codeHost.defaultBranchReader(repo);
    if (value === defaultBranch) return { ok: true, branch: null };
    if (!branchPatternMatches(repo.branches, value)) {
      return { ok: false, reason: `The branch \`${value}\` is not permitted.` };
    }
    if (!(await this.codeHost.branchExists(repo, value))) {
      return { ok: false, reason: `The branch \`${value}\` does not exist in ${repo.repo}.` };
    }
    return { ok: true, branch: value };
  }

  private async refuseBranch(repo: Config['repositories'][number], key: string, reason: string): Promise<void> {
    const id = `${repo.repo}#${key}`;
    if (this.branchRefused.has(id)) return;
    this.branchRefused.add(id);
    log('poller', `${id}: ${reason} The task does not start.`);
    if (!this.tracker.write) return;
    try {
      const issue = await this.tracker.issueSnapshot(repo, key);
      if (issue.comments.some((c) => c.body.startsWith(ISSUE_BRANCH_REFUSAL))) return;
      const permitted = ['the default branch', ...repo.branches.map((b) => `\`${b}\``)].join(', ');
      await this.tracker.comment(
        repo,
        key,
        `${ISSUE_BRANCH_REFUSAL}\n\n${reason} The permitted branches are: ${permitted}. ` +
          'Change the branch label (or the Jira branch field) of the issue. The factory starts the task at the next poll.',
      );
    } catch (err) {
      log('poller', `${id}: cannot write the branch comment: ${errorMessage(err)}`);
    }
  }

  private async refuseTitle(repo: Config['repositories'][number], key: string, pattern: string): Promise<void> {
    const id = `${repo.repo}#${key}`;
    if (this.titleRefused.has(id)) return;
    this.titleRefused.add(id);
    log(
      'poller',
      `${id}: the title has no task prefix that matches the commit message pattern. The task does not start.`,
    );
    if (!this.tracker.write) return;
    try {
      const issue = await this.tracker.issueSnapshot(repo, key);
      if (issue.comments.some((c) => c.body.startsWith(ISSUE_TITLE_REFUSAL))) return;
      await this.tracker.comment(
        repo,
        key,
        `${ISSUE_TITLE_REFUSAL}\n\nThe repository needs a task prefix in each commit message. ` +
          `The commit message pattern is:\n\n\`\`\`\n${pattern}\n\`\`\`\n\n` +
          'Change the title so that it starts with a task prefix, for example `TECH Fix the login`, ' +
          '`[CI] Fix the login`, or `ABC-12 Fix the login`. The factory starts the task at the next poll.',
      );
    } catch (err) {
      log('poller', `${id}: cannot write the title comment: ${errorMessage(err)}`);
    }
  }

  private async readLabelTime(
    repo: Config['repositories'][number],
    issue: string,
    task: { id: number; createdAt: Date },
  ): Promise<void> {
    try {
      const at = await this.tracker.triggeredAt(repo, issue, task.createdAt);
      await this.store.setLabeledAt(task.id, at ?? task.createdAt);
    } catch (err) {
      log('poller', `${repo.repo}#${issue}: cannot read the label time: ${errorMessage(err)}`);
    }
  }

  private async followPrs(repo: Config['repositories'][number]): Promise<void> {
    for (const pr of await this.store.listFollowedPrs(repo.repo)) {
      if (pr.state !== 'pr_checks') this.checksSent.delete(pr.taskId);
      try {
        const found = await this.prEvent(repo, pr);
        if (!found) continue;
        await this.deliver(pr, found.event);
        if (found.checksKey) this.checksSent.set(pr.taskId, found.checksKey);
        else this.checksSent.delete(pr.taskId);
        if (found.end)
          await this.store.setPrEnd(pr.taskId, { mergedAt: found.end.mergedAt, closedAt: found.end.closedAt });
        if (found.event.kind !== 'review')
          log(
            'poller',
            `${leadSettings(repo, pr.prRepo).repo}: PR #${pr.prNumber} of task ${pr.taskId}: ${found.event.kind}`,
          );
      } catch (err) {
        log(
          'poller',
          `${leadSettings(repo, pr.prRepo).repo}: PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: ${errorMessage(err)}`,
        );
      }
    }
  }

  private async prEvent(repo: Config['repositories'][number], pr: FollowedPr): Promise<FoundPrEvent | null> {
    const lead = leadSettings(repo, pr.prRepo);
    const watched = await this.pullRequests.watch(lead, pr);
    if (!watched) return null;
    const { end } = watched;
    if (end.mergedAt) return { event: { kind: 'merged' }, end };
    if (!end.open)
      return pr.state === 'pr_ready' || pr.state === 'pr_checks' ? { event: { kind: 'closed' }, end } : null;
    if (pr.state === 'pr_closed') return { event: { kind: 'reopened' }, end: { mergedAt: null, closedAt: null } };
    if (pr.state === 'pr_ready') await this.requestConflictRound(pr, await this.markConflict(pr, end));
    const reviewIds = this.newReviews(pr, lead, pr.prNumber, await watched.reviews());
    for (const other of pr.otherPrs) {
      const settings = leadSettings(repo, other.repo);
      reviewIds.push(
        ...this.newReviews(pr, settings, other.number, await this.pullRequests.reviews(settings, other.number)),
      );
    }
    if (reviewIds.length) return { event: { kind: 'review', reviewIds } };
    return pr.state === 'pr_checks' ? this.checksEvent(repo, pr) : null;
  }

  private async checksEvent(repo: Config['repositories'][number], pr: FollowedPr): Promise<FoundPrEvent | null> {
    const lead = leadSettings(repo, pr.prRepo);
    try {
      const task = await this.store.getTask(pr.taskId);
      if (!task) return null;
      const others = pr.otherPrs.map((o) => ({ repo: leadSettings(repo, o.repo), number: o.number }));
      const stored = (await this.store.getTaskExtra(pr.taskId)).pipeline;
      const ignore = stored ? resolvePipeline(stored).prChecksIgnore : [];
      const checks = await this.pullRequests.checks(lead, task, others, ignore);
      const key = `${pr.prRound}|${checks.headSha}|${checks.result}|${checks.names.join(',')}`;
      if (this.checksSent.get(pr.taskId) === key) return null;
      return {
        event: { kind: 'checks', headSha: checks.headSha, result: checks.result, names: checks.names },
        checksKey: key,
      };
    } catch (err) {
      log(
        'poller',
        `${lead.repo}: PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: warning: cannot read the CI checks: ${errorMessage(err)}`,
      );
      return null;
    }
  }

  private newReviews(pr: FollowedPr, settings: RepoSettings, number: number | null, reviews: PrReview[]): number[] {
    // why: GitHub review IDs come from one sequence for all repositories, so one last ID covers all PRs of the task.
    const fresh = reviews.filter((r) => r.state === 'CHANGES_REQUESTED' && r.id > (pr.prReviewId ?? 0));
    const accepted = (r: { association: string }) => trustedAuthor(settings.authors, r.association, undefined);
    for (const r of fresh) {
      if (accepted(r) || this.untrusted.has(r.id)) continue;
      this.untrusted.add(r.id);
      log(
        'poller',
        `${settings.repo}: PR #${number}: the factory ignores the review of ${r.author} (${r.association}). ` +
          `It takes only ${TRUSTED_ASSOCIATIONS.join(', ')}.`,
      );
    }
    return fresh.filter(accepted).map((r) => r.id);
  }

  private async markConflict(pr: FollowedPr, merge: MergeState): Promise<string | null> {
    const next = nextConflictBase(pr.prConflictBase, merge);
    if (next === pr.prConflictBase) return next;
    try {
      await this.store.setPrConflict(pr.taskId, next);
    } catch (err) {
      log(
        'poller',
        `PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: cannot save the conflict mark: ${errorMessage(err)}`,
      );
    }
    return next;
  }

  private async requestConflictRound(pr: FollowedPr, mark: string | null): Promise<void> {
    if (mark === null) {
      this.conflictSignaled.delete(pr.taskId);
      return;
    }
    if (pr.prConflictBase !== null && this.conflictSignaled.has(pr.taskId)) return;
    this.conflictSignaled.add(pr.taskId);
    try {
      await this.temporal.workflow.getHandle(pr.workflowId).signal(resolveConflictSignal, { source: 'poller' });
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return;
      log(
        'poller',
        `PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: cannot send the conflict signal: ${errorMessage(err)}`,
      );
    }
  }

  private async deliver(pr: FollowedPr, event: PrEvent): Promise<void> {
    try {
      await this.temporal.workflow.getHandle(pr.workflowId).signal(prEventSignal, event);
      return;
    } catch (err) {
      if (!(err instanceof WorkflowNotFoundError)) throw err;
    }
    if (event.kind === 'checks') return;
    if (event.kind === 'review') {
      if (this.noWorkflow.has(pr.taskId)) return;
      this.noWorkflow.add(pr.taskId);
      log('poller', `Task ${pr.taskId} has no running workflow. The review starts no PR round.`);
      return;
    }
    const [state, note] = NO_WORKFLOW_STATE[event.kind];
    const task = await this.store.getTask(pr.taskId);
    await this.store.setTaskState(pr.taskId, {
      state,
      step: null,
      round: task?.round ?? 0,
      note,
      final: TASK_STATE_INFO[state].final,
    });
    await publishStatus({ config: this.holder.current(), store: this.store, tracker: this.tracker }, pr.taskId, state);
  }
}

type FoundPrEvent = { event: PrEvent; end?: { mergedAt: Date | null; closedAt: Date | null }; checksKey?: string };

type MergeState = Pick<PullRequestEnd, 'mergeable' | 'mergeableState' | 'baseRef'>;

export function nextConflictBase(current: string | null, merge: MergeState): string | null {
  if (merge.mergeableState === 'dirty') return merge.baseRef;
  if (merge.mergeable === null || merge.mergeableState === 'unknown' || merge.mergeableState === null) return current;
  return null;
}

const NO_WORKFLOW_STATE: Record<Exclude<PrEvent['kind'], 'review' | 'checks'>, [TaskState, string]> = {
  merged: ['merged', 'The PR is merged.'],
  closed: ['pr_closed', 'The PR is closed with no merge.'],
  reopened: ['pr_ready', 'The PR is open again.'],
};
