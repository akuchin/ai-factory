/**
 * One list of task states and status labels for all stages.
 * The Temporal workflow owns the state. The database keeps a copy.
 */
export const TASK_STATES = [
  'queued',
  'spec_running',
  'spec_review',
  'coding',
  'reviewing',
  'needs_spec_change',
  'pr_ready',
  'stopped',
  'failed',
  'cancelled',
] as const;

export type TaskState = (typeof TASK_STATES)[number];

export interface TaskStateInfo {
  label: string;
  title: string;
  /** True if the workflow does no more work in this state. */
  final: boolean;
}

export const TASK_STATE_INFO: Record<TaskState, TaskStateInfo> = {
  queued: { label: 'factory-queued', title: 'Queued', final: false },
  spec_running: { label: 'factory-spec', title: 'Spec', final: false },
  spec_review: { label: 'factory-spec-review', title: 'Spec review', final: false },
  coding: { label: 'factory-coding', title: 'Coding', final: false },
  reviewing: { label: 'factory-review', title: 'Review & QA', final: false },
  needs_spec_change: {
    label: 'factory-needs-spec-change',
    title: 'Needs spec change',
    final: false,
  },
  pr_ready: { label: 'factory-pr-ready', title: 'PR ready', final: true },
  stopped: { label: 'factory-stopped', title: 'Stopped', final: false },
  failed: { label: 'factory-failed', title: 'Failed', final: false },
  cancelled: { label: 'factory-cancelled', title: 'Cancelled', final: true },
};

/** States in which the "Stop" button works. */
export const STOPPABLE_STATES: readonly TaskState[] = ['queued', 'spec_running', 'coding', 'reviewing'];
/** States in which the "Retry" button works. */
export const RETRYABLE_STATES: readonly TaskState[] = ['stopped', 'failed'];
/** States in which the "Cancel" button works: all states that are not final. */
export const CANCELLABLE_STATES: readonly TaskState[] = TASK_STATES.filter((s) => !TASK_STATE_INFO[s].final);

export const RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];
