import type { EpicDto, EpicStoryDto, TaskDto, TaskState } from '@ai-factory/shared';

/** The body of POST /api/tasks/:id/epic/action. The factory has no shared type for it. */
export type EpicAction = 'skip' | 'restart' | 'retry_sync' | 'resolve_sync' | 'replan';

const ENDED_NO_MERGE: readonly TaskState[] = ['cancelled', 'pr_closed'];

/** The epic waits for "Restart" or "Skip" of these stories. A failed or stopped story has "Retry" on its own page. */
export const endedWithoutMerge = (s: EpicStoryDto) =>
  !s.skipped && s.state !== null && ENDED_NO_MERGE.includes(s.state);

export function epicProgress(epic: EpicDto) {
  const all = [...epic.stories, ...epic.fixStories];
  return {
    merged: epic.stories.filter((s) => !s.skipped && s.state === 'merged').length,
    skipped: epic.stories.filter((s) => s.skipped).length,
    total: epic.stories.length,
    costUsd: all.reduce((sum, s) => sum + s.costUsd, 0),
  };
}

/** The workflow joins the reasons with a new line and keeps the first blocked key in `step`. */
export const syncBlocked = (t: Pick<TaskDto, 'step' | 'error'>) =>
  t.step === 'sync' || (t.error ?? '').split('\n').some((line) => line.startsWith('The sync'));

export function epicMark(t: Pick<TaskDto, 'kind' | 'issueNumber' | 'storyKey'>): string | null {
  if (t.kind === 'epic') return 'epic';
  if (t.kind === 'story') return `epic #${t.issueNumber} · ${t.storyKey}`;
  return null;
}
