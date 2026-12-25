import type { TaskDto } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { useEpicOpen } from '../src/composables/useEpicOpen';

const epic = { id: 1, state: 'coding' } as TaskDto;
const waits = [{ state: 'spec_review' } as TaskDto];
const works = [{ state: 'coding' } as TaskDto];

describe('the open state of an epic', () => {
  it('does not change for an epic that the page already showed, when new data arrives', () => {
    const { isOpen } = useEpicOpen();
    expect(isOpen(epic, works)).toBe(true);
    expect(isOpen({ ...epic, state: 'merged' }, works)).toBe(true);
  });

  it('follows a click and not the data', () => {
    const { isOpen, toggleEpic } = useEpicOpen();
    toggleEpic(epic, waits);
    expect(isOpen(epic, waits)).toBe(false);
  });
});
