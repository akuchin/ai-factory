/** The Temporal workflow owns the state. The database keeps a copy. */
export const TASK_STATES = [
  'queued',
  'spec_running',
  'spec_review',
  'coding',
  'reviewing',
  'needs_spec_change',
  'stories_running',
  'epic_blocked',
  'pr_ready',
  'pr_closed',
  'merged',
  'stopped',
  'failed',
  'cancelled',
] as const;

export type TaskState = (typeof TASK_STATES)[number];

interface TaskStateInfo {
  label: string;
  title: string;
  /**
   * True if the workflow does no more work in this state. A task in pr_closed still comes back to pr_ready
   * when a person reopens the PR in time.
   */
  final: boolean;
  /** The color of the GitHub label, 6 hex digits. */
  color: string;
}

export const TASK_STATE_INFO: Record<TaskState, TaskStateInfo> = {
  queued: { label: 'factory-working', title: 'Queued', final: false, color: 'c5def5' },
  spec_running: { label: 'factory-working', title: 'Spec', final: false, color: 'c5def5' },
  spec_review: { label: 'factory-needs-you', title: 'Spec review', final: false, color: 'fbca04' },
  coding: { label: 'factory-working', title: 'Coding', final: false, color: 'c5def5' },
  reviewing: { label: 'factory-working', title: 'Review & QA', final: false, color: 'c5def5' },
  needs_spec_change: {
    label: 'factory-needs-you',
    title: 'Needs spec change',
    final: false,
    color: 'fbca04',
  },
  stories_running: { label: 'factory-working', title: 'Stories', final: false, color: 'c5def5' },
  epic_blocked: { label: 'factory-needs-you', title: 'Epic blocked', final: false, color: 'fbca04' },
  pr_ready: { label: 'factory-pr-ready', title: 'PR ready', final: false, color: '0e8a16' },
  pr_closed: { label: 'factory-done', title: 'PR closed', final: true, color: '6f42c1' },
  merged: { label: 'factory-done', title: 'Merged', final: true, color: '6f42c1' },
  stopped: { label: 'factory-needs-you', title: 'Stopped', final: false, color: 'fbca04' },
  failed: { label: 'factory-failed', title: 'Failed', final: false, color: 'd73a4a' },
  cancelled: { label: 'factory-done', title: 'Cancelled', final: true, color: '6f42c1' },
};

/** The names of the stages. The numbers in STAGE_OF index this list. */
export const TASK_STAGES = ['Queued', 'Spec', 'Spec review', 'Coding', 'Review & QA', 'PR'] as const;

export const STAGE_OF: Partial<Record<TaskState, number>> = {
  queued: 0,
  spec_running: 1,
  spec_review: 2,
  coding: 3,
  needs_spec_change: 3,
  reviewing: 4,
  stories_running: 3,
  epic_blocked: 3,
  pr_ready: 5,
  pr_closed: 5,
  merged: 5,
};

export function taskStage(state: TaskState, stepState: TaskState | null): number {
  const known = STAGE_OF[state];
  if (known !== undefined) return known;
  return (stepState !== null && STAGE_OF[stepState]) || 0;
}

export const STOPPABLE_STATES: readonly TaskState[] = ['queued', 'spec_running', 'coding', 'reviewing'];
/**
 * Not a filter of `final`: pr_ready is not final, but a merged PR closes the issue and the poller
 * reads only open issues, so the mark must not change after the PR is ready.
 */
export const LABEL_TRACKED_STATES: readonly TaskState[] = [
  'queued',
  'spec_running',
  'spec_review',
  'coding',
  'reviewing',
  'needs_spec_change',
  'stories_running',
  'epic_blocked',
  'stopped',
  'failed',
];
export const RETRYABLE_STATES: readonly TaskState[] = ['stopped', 'failed'];
export const CANCELLABLE_STATES: readonly TaskState[] = TASK_STATES.filter((s) => !TASK_STATE_INFO[s].final);
/** The poller follows the PR of a task in these states. */
export const PR_FOLLOWED_STATES: readonly TaskState[] = ['pr_ready', 'pr_closed'];

const RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];

export const NEEDS_PERSON_STATES: readonly TaskState[] = [
  'spec_review',
  'needs_spec_change',
  'epic_blocked',
  'failed',
  'stopped',
];
export const ERROR_SHOWN_STATES: readonly TaskState[] = ['needs_spec_change', 'epic_blocked', 'failed', 'stopped'];

export const shortSha = (sha: string) => sha.slice(0, 7);
