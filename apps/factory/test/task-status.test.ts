import { describe, expect, it } from 'vitest';
import { type TaskState, type TaskStatus, taskStatus } from '@ai-factory/shared';

describe('taskStatus', () => {
  it.each<[TaskState, TaskStatus]>([
    ['pr_checks', 'active'],
    ['pr_ready', 'waiting_human'],
    ['stopped', 'waiting_human'],
    ['failed', 'failed'],
    ['pr_closed', 'done'],
  ])('a task in %s is %s', (state, status) => {
    expect(taskStatus(state)).toBe(status);
  });
});
