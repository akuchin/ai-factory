import { proxyActivities } from '@temporalio/workflow';
import type { TaskState } from '@ai-factory/shared';
import type { Activities } from '../activities';
import type { PrEvent } from '../signals';

export const WAITED_PR_EVENTS: Partial<Record<TaskState, PrEvent['kind'][]>> = {
  pr_ready: ['merged', 'closed', 'review'],
  pr_closed: ['merged', 'reopened'],
};

export const act = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 20 },
});

// why: One attempt: the activity catches its own errors, and the review does not wait for the translation.
export const { translateSpec } = proxyActivities<Activities>({
  startToCloseTimeout: '10 minutes',
  retry: { maximumAttempts: 1 },
});

/**
 * why: A workflow that was in a PR round at the deploy of the triage replays its history with no triage step.
 * Its round keeps the route of that time: a fix round in the code.
 */
export const TRIAGE_PATCH = 'pr-triage';
export const SPEC_TRANSLATION_PATCH = 'spec-translation';
export const EPIC_FINAL_SYNC_PATCH = 'epic-final-sync';
/** why: A workflow history from before the sync with the base branch replays with no sync. See docs/PIPELINE.md. */
export const PUSH_SYNC_PATCH = 'task-push-sync';
/** why: A workflow history from before the conflict round pushes the branch with the conflict. */
export const PUSH_CONFLICT_PATCH = 'task-push-conflict';
/** why: A workflow history from before the conflict round of a waiting PR never leaves followPr() for a conflict. */
export const PR_CONFLICT_ROUND_PATCH = 'pr-conflict-round';
/** why: A workflow history from before the sync before the triage starts the triage of a PR with a conflict mark at once. */
export const PR_ROUND_SYNC_PATCH = 'pr-round-sync';
/** why: A history from before it runs review and QA after a conflict round with no new commit. */
export const EMPTY_CONFLICT_ROUND_PATCH = 'empty-conflict-round';
/** why: A history from before it schedules no activity after "Retry". */
export const RETRY_SCRIPTS_PATCH = 'retry-scripts';
