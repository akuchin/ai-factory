import { describe, expect, it } from 'vitest';
import { STAGE_OF, TASK_STATES, taskStage, type TaskState } from '@ai-factory/shared';

describe('taskStage', () => {
  it('R7: a failed, stopped or cancelled task gets the stage of its last working state', () => {
    expect(taskStage('failed', 'reviewing')).toBe(4);
    expect(taskStage('stopped', 'coding')).toBe(3);
    expect(taskStage('cancelled', 'spec_review')).toBe(2);
    expect(taskStage('failed', 'spec_running')).toBe(1);
    expect(taskStage('failed', 'queued')).toBe(0);
    expect(taskStage('failed', null)).toBe(0);
  });

  it('R8: a state with a stage ignores the last working state', () => {
    const others: (TaskState | null)[] = [null, ...TASK_STATES];
    for (const state of TASK_STATES) {
      const known = STAGE_OF[state];
      if (known === undefined) continue;
      for (const x of others) expect(taskStage(state, x)).toBe(known);
    }
  });

  it('R10: the function takes no step name', () => {
    expect(taskStage.length).toBe(2);
  });
});
