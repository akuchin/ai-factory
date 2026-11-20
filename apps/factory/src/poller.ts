import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdReusePolicy,
  WorkflowNotFoundError,
  type Client,
} from '@temporalio/client';
import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import type { Config } from './config';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import type { FollowedPr } from './domain/task';
import { type GitHubClient, type PullRequestEnd, TRUSTED_ASSOCIATIONS } from './github/github';
import { simulatedMergeState, simulatedReviewIds } from './github/simulated-pr';
import { publishStatus } from './temporal/status';
import { type PrEvent, prEventSignal, resolveConflictSignal, taskWorkflow } from './temporal/workflows';
import { errorMessage, log } from './util';

export const workflowIdFor = (repo: string, issue: number) => `task:${repo}#${issue}`;

/** It is a timer in the factory process, not a workflow. */
export class Poller {
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private intervalSeconds = 0;
  private running = false;
  /** The tasks with no running workflow that got a review. The log tells it one time. */
  private readonly noWorkflow = new Set<number>();
  /** The untrusted reviews that the log told about. */
  private readonly untrusted = new Set<number>();
  /** The tasks that got the conflict signal for their current mark. A new poller sends it again for a saved mark. */
  private readonly conflictSignaled = new Set<number>();

  constructor(
    private readonly holder: ConfigHolder,
    private readonly store: Store,
    private readonly github: GitHubClient,
    private readonly temporal: Client,
  ) {}

  start(): void {
    const run = () => void this.pollAll().catch((err) => log('poller', errorMessage(err)));
    this.stop();
    run();
    this.intervalSeconds = this.holder.current().pollIntervalSeconds;
    this.timer = setInterval(run, this.intervalSeconds * 1000);
    this.unsubscribe = this.holder.onReplace((next) => {
      if (next.pollIntervalSeconds === this.intervalSeconds) return;
      if (this.timer) clearInterval(this.timer);
      this.intervalSeconds = next.pollIntervalSeconds;
      this.timer = setInterval(run, this.intervalSeconds * 1000);
    });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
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
        // A problem with one PR does not stop the poll of the issues.
        await this.followPrs(repo).catch((err) => log('poller', `${repo.repo}: PR follow-up: ${errorMessage(err)}`));
      }
    } finally {
      this.running = false;
    }
  }

  private async pollRepo(repo: Config['repositories'][number], config: Config): Promise<void> {
    const issues = await this.github.listLabeledIssues(repo);
    await this.store.syncLabelPresence(
      repo.repo,
      issues.map((i) => i.number),
    );
    for (const issue of issues) {
      const workflowId = workflowIdFor(repo.repo, issue.number);
      // The database decides if a task exists. Temporal removes closed workflows after the retention period.
      const task = await this.store.ensureTask(repo.repo, issue, workflowId, 'task');
      if (!task.labeledAt) await this.readLabelTime(repo, issue.number, task);
      if (task.workflowStarted) continue;
      await this.store.saveTaskSettings(task.id, {
        githubWrite: config.github.write,
        gitAuthor: repo.gitAuthor ?? config.gitAuthor,
      });
      try {
        await this.temporal.workflow.start(taskWorkflow, {
          taskQueue: config.temporal.taskQueue,
          workflowId,
          // The database keeps one task for each issue. A closed workflow of a removed task can start again.
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          // The workflow reads the pipeline of the repository in its first activity.
          args: [{ taskId: task.id }],
        });
        log('poller', `Started task ${task.id} for ${repo.repo}#${issue.number}`);
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      }
      await this.store.markWorkflowStarted(task.id);
    }
  }

  /**
   * The lead time starts when a person adds the label, not when the poller sees it.
   * The factory reads the time one time for each task. Without a "labeled" event, the task creation time is used.
   * After an error, the next poll tries again.
   */
  private async readLabelTime(
    repo: Config['repositories'][number],
    issue: number,
    task: { id: number; createdAt: Date },
  ): Promise<void> {
    try {
      const at = await this.github.labeledAt(repo, issue, task.createdAt);
      await this.store.setLabeledAt(task.id, at ?? task.createdAt);
    } catch (err) {
      log('poller', `${repo.repo}#${issue}: cannot read the label time: ${errorMessage(err)}`);
    }
  }

  /**
   * The lead time ends at the merge. The workflow gets the merge, the close, the reopen, and the new
   * "Request changes" reviews. It ignores an event that it does not wait for.
   * The PR end is saved only after the event arrives: the task leaves the list at the save, and a lost
   * signal must come again on the next poll.
   */
  private async followPrs(repo: Config['repositories'][number]): Promise<void> {
    for (const pr of await this.store.listFollowedPrs(repo.repo)) {
      try {
        const found = await this.prEvent(repo, pr);
        if (!found) continue;
        await this.deliver(pr, found.event);
        if (found.end)
          await this.store.setPrEnd(pr.taskId, { mergedAt: found.end.mergedAt, closedAt: found.end.closedAt });
        if (found.event.kind !== 'review')
          log('poller', `${repo.repo}: PR #${pr.prNumber} of task ${pr.taskId}: ${found.event.kind}`);
      } catch (err) {
        log('poller', `${repo.repo}: PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: ${errorMessage(err)}`);
      }
    }
  }

  private async prEvent(repo: Config['repositories'][number], pr: FollowedPr): Promise<FoundPrEvent | null> {
    if (pr.prNumber === null) {
      if (pr.state !== 'pr_ready') return null;
      const body = (await this.store.lastIssueBody(pr.taskId)) ?? '';
      // A simulated PR has no GitHub data. The poller does not read the default branch, so `main` stands for it.
      const mergeableState = simulatedMergeState(body);
      const mark = await this.markConflict(pr, {
        mergeable: mergeableState === 'clean',
        mergeableState,
        baseRef: pr.baseBranch ?? 'main',
      });
      await this.requestConflictRound(pr, mark);
      const reviewIds = simulatedReviewIds(body, pr.prReviewId);
      return reviewIds.length ? { event: { kind: 'review', reviewIds } } : null;
    }
    const end = await this.github.pullRequestEnd(repo, pr.prNumber);
    if (end.mergedAt) return { event: { kind: 'merged' }, end };
    if (!end.open) return pr.state === 'pr_ready' ? { event: { kind: 'closed' }, end } : null;
    if (pr.state === 'pr_closed') return { event: { kind: 'reopened' }, end: { mergedAt: null, closedAt: null } };
    if (pr.state === 'pr_ready') await this.requestConflictRound(pr, await this.markConflict(pr, end));
    const fresh = (await this.github.listReviews(repo, pr.prNumber)).filter(
      (r) => r.state === 'CHANGES_REQUESTED' && r.id > (pr.prReviewId ?? 0),
    );
    for (const r of fresh) {
      if (TRUSTED_ASSOCIATIONS.includes(r.association) || this.untrusted.has(r.id)) continue;
      this.untrusted.add(r.id);
      log(
        'poller',
        `${repo.repo}: PR #${pr.prNumber}: the factory ignores the review of ${r.author} (${r.association}). ` +
          `It takes only ${TRUSTED_ASSOCIATIONS.join(', ')}.`,
      );
    }
    const reviewIds = fresh.filter((r) => TRUSTED_ASSOCIATIONS.includes(r.association)).map((r) => r.id);
    return reviewIds.length ? { event: { kind: 'review', reviewIds } } : null;
  }

  /** A failed write does not stop the review check of the same PR. */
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

  /**
   * The poller does not know the pipeline of the task: the workflow decides with `prConflict` and drops the request
   * in the "button" mode. A failed signal does not stop the review check of the same PR.
   */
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

  /**
   * A task with no running workflow (for example, a task from before the PR rounds) gets the state from the
   * poller. A review cannot start a PR round without a workflow.
   */
  private async deliver(pr: FollowedPr, event: PrEvent): Promise<void> {
    try {
      await this.temporal.workflow.getHandle(pr.workflowId).signal(prEventSignal, event);
      return;
    } catch (err) {
      if (!(err instanceof WorkflowNotFoundError)) throw err;
    }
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
    await publishStatus({ config: this.holder.current(), store: this.store, github: this.github }, pr.taskId, state);
  }
}

type FoundPrEvent = { event: PrEvent; end?: { mergedAt: Date | null; closedAt: Date | null } };

type MergeState = Pick<PullRequestEnd, 'mergeable' | 'mergeableState' | 'baseRef'>;

/** GitHub gives `mergeable: null` or `unknown` while it calculates. The mark stays, so the badge does not flicker. */
export function nextConflictBase(current: string | null, merge: MergeState): string | null {
  if (merge.mergeableState === 'dirty') return merge.baseRef;
  if (merge.mergeable === null || merge.mergeableState === 'unknown' || merge.mergeableState === null) return current;
  return null;
}

const NO_WORKFLOW_STATE: Record<Exclude<PrEvent['kind'], 'review'>, [TaskState, string]> = {
  merged: ['merged', 'The PR is merged.'],
  closed: ['pr_closed', 'The PR is closed with no merge.'],
  reopened: ['pr_ready', 'The PR is open again.'],
};
