import type { TaskDto } from '@ai-factory/shared';
import type { Task } from '../db/store';
import { iso } from '../util';

export function toTaskDto(t: Task): TaskDto {
  return {
    ...t,
    activeRunStartedAt: iso(t.activeRunStartedAt),
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    finishedAt: iso(t.finishedAt),
    labeledAt: iso(t.labeledAt),
    prMergedAt: iso(t.prMergedAt),
    prClosedAt: iso(t.prClosedAt),
  };
}
