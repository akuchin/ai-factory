import type { TaskState } from './states';

export const TASK_STATUSES = ['active', 'waiting_human', 'failed', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

const STATUS_OF: Record<TaskState, TaskStatus> = {
  queued: 'active',
  spec_running: 'active',
  coding: 'active',
  reviewing: 'active',
  stories_running: 'active',
  spec_review: 'waiting_human',
  needs_spec_change: 'waiting_human',
  epic_blocked: 'waiting_human',
  stopped: 'waiting_human',
  pr_ready: 'waiting_human',
  pr_checks: 'active',
  failed: 'failed',
  merged: 'done',
  pr_closed: 'done',
  cancelled: 'done',
};

export const taskStatus = (state: TaskState): TaskStatus => STATUS_OF[state];
