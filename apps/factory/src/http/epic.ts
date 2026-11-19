import type { EpicDto, EpicStoryDto, StoryRefDto, EpicStory } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { epicBranchFor } from '../domain/branches';
import type { Task } from '../domain/task';

function storyDto(s: EpicStory, t: Task | undefined): EpicStoryDto {
  return {
    ...s,
    taskId: t?.id ?? null,
    // A story task exists from the approval. It is "queued" until its workflow starts.
    state: t && (t.state !== 'queued' || t.activeRunId) ? t.state : null,
    skipped: t?.storySkipped ?? false,
    prNumber: t?.prNumber ?? null,
    prUrl: t?.prUrl ?? null,
    mergedSha: t?.mergedSha ?? null,
    costUsd: t?.costUsd ?? 0,
  };
}

export async function epicDetail(
  store: Store,
  task: Task,
  canView: (repo: string) => boolean,
): Promise<EpicDto | null> {
  if (task.kind !== 'epic') return null;
  const { approvedSpec } = await store.getTaskExtra(task.id);
  const version = approvedSpec ? await store.getSpecVersion(task.id, approvedSpec.version) : null;
  const plan = version?.plan ?? null;
  const tasks = (await store.listStories(task.id)).filter((t) => canView(t.repo));
  const byKey = new Map(tasks.map((t) => [t.storyKey, t]));
  const inPlan = new Set(plan?.stories.map((s) => s.key) ?? []);
  return {
    plan,
    planVersion: approvedSpec?.version ?? null,
    branch: plan ? epicBranchFor(task.issueNumber) : null,
    stories: (plan?.stories ?? []).map((s) => storyDto(s, byKey.get(s.key))),
    fixStories: tasks.filter((t) => !inPlan.has(t.storyKey) && t.story).map((t) => storyDto(t.story as EpicStory, t)),
  };
}

export async function storyDetail(
  store: Store,
  task: Task,
  canView: (repo: string) => boolean,
): Promise<(StoryRefDto & { plan: EpicStory }) | null> {
  if (task.kind !== 'story' || task.epicId === null || !task.story) return null;
  const epic = await store.getTask(task.epicId);
  if (!epic || !canView(epic.repo)) return null;
  return {
    epicTaskId: task.epicId,
    epicTitle: epic.title,
    key: task.storyKey,
    baseBranch: task.baseBranch ?? '',
    plan: task.story,
  };
}
