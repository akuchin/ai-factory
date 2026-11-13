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
  /** The board column of the state. */
  column: BoardColumn;
  /** True if the workflow does no more work in this state. */
  final: boolean;
}

export const TASK_STATE_INFO: Record<TaskState, TaskStateInfo> = {
  queued: { label: 'factory-queued', title: 'Queued', column: 'queued', final: false },
  spec_running: { label: 'factory-spec', title: 'Spec', column: 'spec', final: false },
  spec_review: { label: 'factory-spec-review', title: 'Spec review', column: 'spec_review', final: false },
  coding: { label: 'factory-coding', title: 'Coding', column: 'coding', final: false },
  reviewing: { label: 'factory-review', title: 'Review & QA', column: 'reviewing', final: false },
  needs_spec_change: {
    label: 'factory-needs-spec-change',
    title: 'Needs spec change',
    column: 'attention',
    final: false,
  },
  pr_ready: { label: 'factory-pr-ready', title: 'PR ready', column: 'pr_ready', final: true },
  stopped: { label: 'factory-stopped', title: 'Stopped', column: 'attention', final: false },
  failed: { label: 'factory-failed', title: 'Failed', column: 'attention', final: false },
  cancelled: { label: 'factory-cancelled', title: 'Cancelled', column: 'cancelled', final: true },
};

export const BOARD_COLUMNS = [
  { id: 'queued', title: 'Queued' },
  { id: 'spec', title: 'Spec' },
  { id: 'spec_review', title: 'Spec review' },
  { id: 'coding', title: 'Coding' },
  { id: 'reviewing', title: 'Review & QA' },
  { id: 'pr_ready', title: 'PR ready' },
  { id: 'attention', title: 'Needs attention' },
  { id: 'cancelled', title: 'Cancelled' },
] as const;

export type BoardColumn = (typeof BOARD_COLUMNS)[number]['id'];

/** States in which the "Stop" button works. */
export const STOPPABLE_STATES: readonly TaskState[] = ['queued', 'spec_running', 'coding', 'reviewing'];
/** States in which the "Retry" button works. */
export const RETRYABLE_STATES: readonly TaskState[] = ['stopped', 'failed'];
/** States in which the "Cancel" button works: all states that are not final. */
export const CANCELLABLE_STATES: readonly TaskState[] = TASK_STATES.filter((s) => !TASK_STATE_INFO[s].final);

export const RUN_STATES = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];
