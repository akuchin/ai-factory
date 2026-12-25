import type { EpicDto, EpicStoryDto, StoryRefDto, EpicStory, StateLogEntryDto } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { epicBranchFor } from '../domain/branches';
import type { Task } from '../domain/task';

function storyDto(s: EpicStory, t: Task | undefined, log: Map<number, StateLogEntryDto[]>): EpicStoryDto {
  return {
    ...s,
    taskId: t?.id ?? null,
    state: t && (t.state !== 'queued' || t.activeRunId) ? t.state : null,
    skipped: t?.storySkipped ?? false,
    prNumber: t?.prNumber ?? null,
    prUrl: t?.prUrl ?? null,
    mergedSha: t?.mergedSha ?? null,
    costUsd: t?.costUsd ?? 0,
    history: (t && log.get(t.id)) ?? [],
  };
}

export async function epicDetail(
  store: {
    tasks: Pick<Store['tasks'], 'getTaskExtra'>;
    spec: Pick<Store['spec'], 'getSpecVersion'>;
    stories: Pick<Store['stories'], 'listStories' | 'stateLog'>;
  },
  task: Task,
  canView: (repo: string) => boolean,
): Promise<EpicDto | null> {
  if (task.kind !== 'epic') return null;
  const { approvedSpec } = await store.tasks.getTaskExtra(task.id);
  const version = approvedSpec ? await store.spec.getSpecVersion(task.id, approvedSpec.version) : null;
  const plan = version?.plan ?? null;
  const tasks = (await store.stories.listStories(task.id)).filter((t) => canView(t.repo));
  const byKey = new Map(tasks.map((t) => [t.storyKey, t]));
  const inPlan = new Set(plan?.stories.map((s) => s.key) ?? []);
  const log = await store.stories.stateLog(tasks.map((t) => t.id));
  return {
    plan,
    planVersion: approvedSpec?.version ?? null,
    branch: plan ? epicBranchFor(task) : null,
    stories: (plan?.stories ?? []).map((s) => storyDto(s, byKey.get(s.key), log)),
    fixStories: tasks
      .filter((t) => !inPlan.has(t.storyKey) && t.story)
      .map((t) => storyDto(t.story as EpicStory, t, log)),
  };
}

export async function storyDetail(
  store: { tasks: Pick<Store['tasks'], 'getTask'> },
  task: Task,
  canView: (repo: string) => boolean,
): Promise<(StoryRefDto & { plan: EpicStory }) | null> {
  if (task.kind !== 'story' || task.epicId === null || !task.story) return null;
  const epic = await store.tasks.getTask(task.epicId);
  if (!epic || !canView(epic.repo)) return null;
  return {
    epicTaskId: task.epicId,
    epicTitle: epic.title,
    key: task.storyKey,
    baseBranch: task.baseBranch ?? '',
    plan: task.story,
  };
}
