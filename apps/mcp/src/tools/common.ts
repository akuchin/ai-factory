import type { TaskDto, UiConfigDto } from '@ai-factory/shared';
import { taskStatus } from '@ai-factory/shared';
import { z } from 'zod';
import type { FactoryClient } from '../client';
import { age } from '../format';

export const FINISHED_PAGE = 100;

export async function dashboardBase(client: FactoryClient): Promise<string> {
  const config = await client.getJson<UiConfigDto>('/api/config');
  return (config.publicUrl || client.baseUrl).replace(/\/+$/, '');
}

export const TASK_ITEM = z.object({
  id: z.number(),
  kind: z.enum(['task', 'epic', 'story']),
  repo: z.string(),
  issueKey: z.string(),
  title: z.string(),
  status: z.enum(['active', 'waiting_human', 'failed', 'done']),
  state: z.string(),
  step: z.string().nullable(),
  round: z.number(),
  prUrl: z.string().nullable(),
  updatedAt: z.string(),
  url: z.string(),
});

export type TaskItem = z.infer<typeof TASK_ITEM>;

export function taskItem(t: TaskDto, base: string): TaskItem {
  return {
    id: t.id,
    kind: t.kind,
    repo: t.repo,
    issueKey: t.issueKey,
    title: t.title,
    status: taskStatus(t.state),
    state: t.state,
    step: t.step,
    round: t.round,
    prUrl: t.prUrl,
    updatedAt: t.updatedAt,
    url: `${base}/tasks/${t.id}`,
  };
}

export function taskLine(t: TaskItem): string {
  const pr = t.prUrl ? ` PR ${t.prUrl}` : '';
  return `#${t.id} ${t.issueKey} "${t.title}" status=${t.status} state=${t.state} round=${t.round}${pr} updated ${age(t.updatedAt)} ago`;
}
