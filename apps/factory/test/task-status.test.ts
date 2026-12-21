import { describe, expect, it } from 'vitest';
import { TASK_STATES, TASK_STATUSES, type TaskState, type TaskStatus, taskStatus } from '@ai-factory/shared';

const TABLE: Record<TaskStatus, TaskState[]> = {
  active: ['queued', 'spec_running', 'coding', 'reviewing', 'stories_running', 'pr_checks'],
  waiting_human: ['spec_review', 'needs_spec_change', 'epic_blocked', 'stopped', 'pr_ready'],
  failed: ['failed'],
  done: ['merged', 'pr_closed', 'cancelled'],
};

describe('taskStatus', () => {
  it('gives a known status to each state', () => {
    for (const s of TASK_STATES) expect(TASK_STATUSES).toContain(taskStatus(s));
  });

  it('uses each status for at least one state', () => {
    for (const st of TASK_STATUSES) expect(TASK_STATES.some((s) => taskStatus(s) === st)).toBe(true);
  });

  it.each(Object.entries(TABLE) as [TaskStatus, TaskState[]][])('maps the states of %s', (status, states) => {
    for (const s of states) expect(taskStatus(s)).toBe(status);
    expect(Object.values(TABLE).flat().length).toBe(TASK_STATES.length);
  });
});
