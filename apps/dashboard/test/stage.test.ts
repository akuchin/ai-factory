import type { TaskState } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { stage, stagePartTone, stageTone } from '../src/stage';

const at = (state: TaskState, stepState: TaskState | null = null) => ({ state, stepState });

describe('the stage bar', () => {
  it('gives a different tone to a task that is done, failed, waits for a person, or runs', () => {
    const tones = (['merged', 'failed', 'spec_review', 'coding', 'cancelled'] as const).map((s) => stageTone(at(s)));
    expect(new Set(tones).size).toBe(tones.length);
  });

  it('fills all the parts of a task that is done', () => {
    const task = at('merged');
    expect([0, 1, 2, 3].map((i) => stagePartTone(task, i))).toEqual(Array(4).fill(stageTone(task)));
  });

  it('shows the parts before the current one as done and the parts after it as empty', () => {
    const task = at('failed', 'coding');
    const now = stage(task);
    expect(now).toBeGreaterThan(0);
    expect(stagePartTone(task, now)).toBe(stageTone(task));
    expect(stagePartTone(task, now - 1)).toBe(stageTone(at('merged')));
    expect([stageTone(task), stageTone(at('merged'))]).not.toContain(stagePartTone(task, now + 1));
  });
});
