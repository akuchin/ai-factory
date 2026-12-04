import { describe, expect, it } from 'vitest';
import { toTaskDto } from '../src/http/dto';
import { taskRow } from './helpers/typed-fakes';

describe('toTaskDto', () => {
  const story = { key: 'a', title: 't', body: '', acceptance: [], dependsOn: ['b'], areas: ['x.ts'] };

  it('R2, R3: gives storyPlan of a story and no story or storySkipped keys', () => {
    const dto = toTaskDto(taskRow({ kind: 'story', story, storySkipped: true }));
    expect(dto.storyPlan).toEqual({ dependsOn: ['b'], areas: ['x.ts'], skipped: true });
    expect(dto).not.toHaveProperty('story');
    expect(dto).not.toHaveProperty('storySkipped');
  });

  it('R2: gives null for a task and an epic', () => {
    expect(toTaskDto(taskRow()).storyPlan).toBeNull();
    expect(toTaskDto(taskRow({ kind: 'epic' })).storyPlan).toBeNull();
  });

  it('R2: keeps totalCostUsd', () => {
    expect(toTaskDto(taskRow({ costUsd: 1, totalCostUsd: 3 }))).toMatchObject({ costUsd: 1, totalCostUsd: 3 });
  });

  it('sends the conflict mark only in pr_ready', () => {
    expect(toTaskDto(taskRow({ state: 'pr_ready', prConflictBase: 'main' })).prConflictBase).toBe('main');
    expect(toTaskDto(taskRow({ state: 'merged', prConflictBase: 'main' })).prConflictBase).toBeNull();
    expect(toTaskDto(taskRow({ state: 'pr_closed', prConflictBase: 'main' })).prConflictBase).toBeNull();
  });
});
