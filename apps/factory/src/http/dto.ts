import type { TaskDto, ToolLockDto } from '@ai-factory/shared';
import type { StoredToolLock } from '../db/tool-locks';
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
    prConflictBase: t.state === 'pr_ready' ? t.prConflictBase : null,
    prChecksFailed: t.state === 'pr_ready' ? t.prChecksFailed : null,
  };
}

const textOrNull = (v: unknown) => (typeof v === 'string' ? v : null);

export function toToolLockDto(l: StoredToolLock): ToolLockDto {
  return {
    id: l.id,
    tool: l.tool,
    request: l.request,
    version: l.version,
    backend: l.backend,
    platforms: Object.entries(l.platforms).map(([platform, p]) => ({
      platform,
      checksum: textOrNull(p.checksum),
      url: textOrNull(p.url),
    })),
    lockedBy: l.lockedBy,
    lockedAt: iso(l.lockedAt),
    replacedAt: iso(l.replacedAt),
    floating: l.request !== l.version,
  };
}
