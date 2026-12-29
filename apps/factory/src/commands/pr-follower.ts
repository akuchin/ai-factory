import { TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import type { RepoConfig } from '../config';
import type { ConfigHolder } from '../config-holder';
import type { RepoSettings } from '../config/repo-settings';
import type { Store } from '../db/store';
import type { FollowedPr } from '../domain/task';
import type { PrReview, PullRequestEnd } from '../code-host/code-host';
import { TRUSTED_ASSOCIATIONS, trustedAuthor } from '../code-host/trusted-author';
import type { OtherPr, PullRequestSource } from '../code-host/pull-request-source';
import { ignoredChecks, leadSettings, prTargets } from '../task-repo';
import type { PrEvent } from '../domain/pr';
import { publishStatus } from '../tracker/publish-status';
import type { Tracker } from '../tracker/tracker';
import { errorMessage, log } from '../util';
import type { WorkflowSignals } from './workflow-signals';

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

export interface PrFollowerStore {
  prs: Pick<Store['prs'], 'listFollowedPrs' | 'setPrEnd' | 'setPrConflict'>;
  tasks: Pick<Store['tasks'], 'getTask' | 'getTaskExtra' | 'setTaskState' | 'setStatusLabel'>;
}

export class PrFollower {
  private readonly noWorkflow = new Set<number>();
  private readonly untrusted = new Set<number>();
  private readonly conflictSignaled = new Set<number>();
  private readonly checksSent = new Map<number, string>();

  constructor(
    private readonly holder: ConfigHolder,
    private readonly store: PrFollowerStore,
    private readonly tracker: Tracker,
    private readonly pullRequests: PullRequestSource,
    private readonly signals: Pick<WorkflowSignals, 'prEvent' | 'resolveConflict'>,
  ) {}

  async follow(repo: RepoConfig): Promise<void> {
    for (const pr of await this.store.prs.listFollowedPrs(repo.repo)) {
      if (pr.state !== 'pr_checks') this.checksSent.delete(pr.taskId);
      try {
        const found = await this.prEvent(repo, pr);
        if (!found) continue;
        await this.deliver(pr, found.event);
        if (found.checksKey) this.checksSent.set(pr.taskId, found.checksKey);
        else this.checksSent.delete(pr.taskId);
        if (found.end)
          await this.store.prs.setPrEnd(pr.taskId, { mergedAt: found.end.mergedAt, closedAt: found.end.closedAt });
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

  private async prEvent(repo: RepoConfig, pr: FollowedPr): Promise<FoundPrEvent | null> {
    const { lead, others } = prTargets(repo, pr.prRepo, pr.otherPrs);
    const watched = await this.pullRequests.watch(lead, pr);
    if (!watched) return null;
    const { end } = watched;
    if (end.mergedAt) return { event: { kind: 'merged' }, end };
    if (!end.open)
      return pr.state === 'pr_ready' || pr.state === 'pr_checks' ? { event: { kind: 'closed' }, end } : null;
    if (pr.state === 'pr_closed') return { event: { kind: 'reopened' }, end: { mergedAt: null, closedAt: null } };
    if (pr.state === 'pr_ready') await this.requestConflictRound(pr, await this.markConflict(pr, end));
    const reviewIds = this.newReviews(pr, lead, pr.prNumber, await watched.reviews());
    for (const { repo: settings, number } of others) {
      reviewIds.push(...this.newReviews(pr, settings, number, await this.pullRequests.reviews(settings, number)));
    }
    if (reviewIds.length) return { event: { kind: 'review', reviewIds } };
    return pr.state === 'pr_checks' ? this.checksEvent(pr, lead, others) : null;
  }

  private async checksEvent(pr: FollowedPr, lead: RepoSettings, others: OtherPr[]): Promise<FoundPrEvent | null> {
    try {
      const task = await this.store.tasks.getTask(pr.taskId);
      if (!task) return null;
      const ignore = ignoredChecks((await this.store.tasks.getTaskExtra(pr.taskId)).pipeline);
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
      await this.store.prs.setPrConflict(pr.taskId, next);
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
      await this.signals.resolveConflict(pr.workflowId, { source: 'poller' });
    } catch (err) {
      log(
        'poller',
        `PR #${pr.prNumber ?? 'simulated'} of task ${pr.taskId}: cannot send the conflict signal: ${errorMessage(err)}`,
      );
    }
  }

  private async deliver(pr: FollowedPr, event: PrEvent): Promise<void> {
    const { sent } = await this.signals.prEvent(pr.workflowId, event);
    if (sent) return;
    if (event.kind === 'checks') return;
    if (event.kind === 'review') {
      if (this.noWorkflow.has(pr.taskId)) return;
      this.noWorkflow.add(pr.taskId);
      log('poller', `Task ${pr.taskId} has no running workflow. The review starts no PR round.`);
      return;
    }
    const [state, note] = NO_WORKFLOW_STATE[event.kind];
    const task = await this.store.tasks.getTask(pr.taskId);
    await this.store.tasks.setTaskState(pr.taskId, {
      state,
      step: null,
      round: task?.round ?? 0,
      note,
      final: TASK_STATE_INFO[state].final,
    });
    await publishStatus({ config: this.holder.current(), store: this.store, tracker: this.tracker }, pr.taskId, state);
  }
}
