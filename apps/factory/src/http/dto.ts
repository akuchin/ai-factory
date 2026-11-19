import type { TaskDto } from '@ai-factory/shared';
import type { Task } from '../domain/task';
import { iso } from '../util';

export function toTaskDto(task: Task): TaskDto {
  const { prReviewId: _, ...t } = task;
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
