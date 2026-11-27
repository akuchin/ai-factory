import { type IssueIdentity, issueLabel } from './issue';
import type { TaskState } from './states';

export const DONE_STATES: readonly TaskState[] = ['pr_ready', 'pr_closed', 'merged'];

export type FinishedGroup = 'done' | 'cancelled';

export const FINISHED_GROUP_STATES: Record<FinishedGroup, readonly TaskState[]> = {
  done: DONE_STATES,
  cancelled: ['cancelled'],
};

export const FINISHED_STATES: readonly TaskState[] = [...DONE_STATES, 'cancelled'];

export const FINISHED_PAGE_MAX = 100;

export function matchesText(t: IssueIdentity & { title: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return issueLabel(t).toLowerCase().includes(q) || t.title.toLowerCase().includes(q);
}
