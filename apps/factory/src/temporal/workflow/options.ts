import { proxyActivities } from '@temporalio/workflow';
import type { TaskState } from '@ai-factory/shared';
import type { Activities } from '../activities';
import { HEARTBEAT_TIMEOUT } from '../heartbeat';
import type { PrEvent } from '../../domain/pr';

export const WAITED_PR_EVENTS: Partial<Record<TaskState, PrEvent['kind'][]>> = {
  pr_ready: ['merged', 'closed', 'review'],
  pr_checks: ['merged', 'closed', 'review', 'checks'],
  pr_closed: ['merged', 'reopened'],
};

export const act = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 20 },
});

export const gitAct = proxyActivities<Activities>({
  startToCloseTimeout: '15 minutes',
  heartbeatTimeout: HEARTBEAT_TIMEOUT,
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
export const PR_CHECKS_PATCH = 'pr-checks';
export const SPEC_TRANSLATION_PATCH = 'spec-translation';
/** why: A history from before it schedules no activity after "Retry". */
export const WITH_SELECTION_PATCH = 'with-selection';
/** why: A history from before it schedules no activity at the start of a round. */
export const ROUND_SCRIPTS_PATCH = 'round-scripts';
export const RETRY_SCRIPTS_PATCH = 'retry-scripts';
export const NEEDS_REPOS_PATCH = 'needs-repos';
export const BASELINE_CHECK_PATCH = 'baseline-check';
export const EARLY_BASELINE_PATCH = 'early-baseline-check';
