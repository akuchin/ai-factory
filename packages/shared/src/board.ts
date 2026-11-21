import type { TaskState } from './states';

export const DONE_STATES: readonly TaskState[] = ['pr_ready', 'pr_closed', 'merged'];

export type FinishedGroup = 'done' | 'cancelled';

export const FINISHED_GROUP_STATES: Record<FinishedGroup, readonly TaskState[]> = {
  done: DONE_STATES,
  cancelled: ['cancelled'],
};

/** The server gives these tasks in pages. A story goes with its epic. */
export const FINISHED_STATES: readonly TaskState[] = [...DONE_STATES, 'cancelled'];

export const FINISHED_PAGE_MAX = 100;

/** The server does the same match in SQL (`Store.finishedTasks`). Keep the two the same. */
export function matchesText(t: { repo: string; issueNumber: number; title: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${t.repo}#${t.issueNumber}`.toLowerCase().includes(q) || t.title.toLowerCase().includes(q);
}
