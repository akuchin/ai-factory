/** The Temporal workflow owns the state. The database keeps a copy. */
export const TASK_STATES = [
  'queued',
  'spec_running',
  'spec_review',
  'coding',
  'reviewing',
  'needs_spec_change',
  'pr_ready',
  'pr_closed',
  'merged',
  'stopped',
  'failed',
  'cancelled',
] as const;

export type TaskState = (typeof TASK_STATES)[number];

export interface TaskStateInfo {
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
  queued: { label: 'factory-queued', title: 'Queued', final: false, color: 'c5def5' },
  spec_running: { label: 'factory-spec', title: 'Spec', final: false, color: 'c5def5' },
  spec_review: { label: 'factory-spec-review', title: 'Spec review', final: false, color: 'c5def5' },
  coding: { label: 'factory-coding', title: 'Coding', final: false, color: 'c5def5' },
  reviewing: { label: 'factory-review', title: 'Review & QA', final: false, color: 'c5def5' },
  needs_spec_change: {
    label: 'factory-needs-spec-change',
    title: 'Needs spec change',
    final: false,
    color: 'c5def5',
  },
  pr_ready: { label: 'factory-pr-ready', title: 'PR ready', final: false, color: '0e8a16' },
  pr_closed: { label: 'factory-pr-closed', title: 'PR closed', final: true, color: 'c5def5' },
  merged: { label: 'factory-merged', title: 'Merged', final: true, color: '6f42c1' },
  stopped: { label: 'factory-stopped', title: 'Stopped', final: false, color: 'c5def5' },
  failed: { label: 'factory-failed', title: 'Failed', final: false, color: 'd73a4a' },
  cancelled: { label: 'factory-cancelled', title: 'Cancelled', final: true, color: 'c5def5' },
};

export const STAGE_OF: Partial<Record<TaskState, number>> = {
  queued: 0,
  spec_running: 1,
  spec_review: 2,
  coding: 3,
  needs_spec_change: 3,
  reviewing: 4,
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
export const RETRYABLE_STATES: readonly TaskState[] = ['stopped', 'failed'];
export const CANCELLABLE_STATES: readonly TaskState[] = TASK_STATES.filter((s) => !TASK_STATE_INFO[s].final);
/** The poller follows the PR of a task in these states. */
export const PR_FOLLOWED_STATES: readonly TaskState[] = ['pr_ready', 'pr_closed'];

export const RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];

export const NEEDS_PERSON_STATES: readonly TaskState[] = ['spec_review', 'needs_spec_change', 'failed', 'stopped'];
export const ERROR_SHOWN_STATES: readonly TaskState[] = ['needs_spec_change', 'failed', 'stopped'];

export const shortSha = (sha: string) => sha.slice(0, 7);
