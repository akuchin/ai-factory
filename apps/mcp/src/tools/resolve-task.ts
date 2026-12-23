import type { FinishedTasksDto, TaskDto } from '@ai-factory/shared';
import type { FactoryClient } from '../client';
import { ToolInputError } from '../format';
import { REF_FORMS, type TaskRef, parseRef } from '../ref';
import { FINISHED_PAGE } from './common';

const SEARCH_PAGES = 5;

const sameRepo = (a: string | null, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();

function refMatches(t: TaskDto, ref: TaskRef): boolean {
  switch (ref.form) {
    case 'id':
      return t.id === ref.id;
    case 'issue':
      return sameRepo(t.repo, ref.repo) && t.issueNumber === ref.issueNumber;
    case 'pr':
      return t.prNumber === ref.prNumber && sameRepo(t.prRepo ?? t.repo, ref.repo);
    case 'key':
      return t.issueKey.toLowerCase() === ref.key.toLowerCase();
  }
}

async function searchFinished(client: FactoryClient, ref: TaskRef): Promise<TaskDto[]> {
  const found: TaskDto[] = [];
  for (let page = 0; page < SEARCH_PAGES; page++) {
    const params = new URLSearchParams({
      group: 'all',
      offset: String(page * FINISHED_PAGE),
      limit: String(FINISHED_PAGE),
    });
    if (ref.form === 'key') params.set('q', ref.key);
    if (ref.form === 'issue') {
      params.set('q', String(ref.issueNumber));
      params.set('repo', ref.repo);
    }
    const { tasks } = await client.getJson<FinishedTasksDto>(`/api/tasks/finished?${params}`);
    found.push(...tasks.filter((t) => refMatches(t, ref)));
    if (tasks.length < FINISHED_PAGE || ref.form !== 'pr') break;
  }
  return found;
}

export async function resolveTask(client: FactoryClient, refText: string): Promise<{ id: number; others: number[] }> {
  const ref = parseRef(refText);
  if (!ref) throw new ToolInputError(`The ref is not valid. Use ${REF_FORMS}. Or call factory_tasks with query.`);
  if (ref.form === 'id') return { id: ref.id, others: [] };
  const live = (await client.getJson<TaskDto[]>('/api/tasks/live')).filter((t) => refMatches(t, ref));
  const finished = await searchFinished(client, ref);
  const byId = new Map<number, TaskDto>();
  for (const t of [...live, ...finished]) byId.set(t.id, t);
  const all = [...byId.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const newest = all[0];
  if (!newest) {
    throw new ToolInputError(`No task matches "${refText}". Use ${REF_FORMS}. Or call factory_tasks with query.`);
  }
  return { id: newest.id, others: all.slice(1).map((t) => t.id) };
}
