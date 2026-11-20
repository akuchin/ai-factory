import type { TaskDto } from '@ai-factory/shared';
import type { Task } from '../domain/task';
import { iso } from '../util';

export function toTaskDto(task: Task): TaskDto {
  const { prReviewId: _, story, storySkipped, ...t } = task;
  return {
    ...t,
    storyPlan: story ? { dependsOn: story.dependsOn, areas: story.areas, skipped: storySkipped } : null,
    activeRunStartedAt: iso(t.activeRunStartedAt),
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    finishedAt: iso(t.finishedAt),
    labeledAt: iso(t.labeledAt),
    prMergedAt: iso(t.prMergedAt),
    prClosedAt: iso(t.prClosedAt),
    // The mark stays in the database after the task leaves pr_ready. An old mark must not show.
    prConflictBase: t.state === 'pr_ready' ? t.prConflictBase : null,
  };
}
