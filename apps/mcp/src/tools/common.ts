import { MAX_FULL_LOG_CHARS } from '@ai-factory/shared';
import type { AttentionDto, Finding, TaskDto, UiConfigDto } from '@ai-factory/shared';
import { ATTENTION_TITLES, taskStatus } from '@ai-factory/shared';
import { z } from 'zod';
import type { FactoryClient } from '../client';
import { age, oneLine } from '../format';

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

export const REF = z
  .string()
  .min(1)
  .max(300)
  .describe('Task id, dashboard URL .../tasks/<id>, owner/repo#42, GitHub PR URL, or issue key like PROJ-123.');

export const ATTENTION = z.object({ reason: z.string(), title: z.string(), details: z.array(z.string()) });

type AttentionItem = z.infer<typeof ATTENTION>;

export function attentionItem(a: AttentionDto | null): AttentionItem | null {
  return a ? { reason: a.reason, title: ATTENTION_TITLES[a.reason], details: a.details } : null;
}

export function attentionLines(a: AttentionItem): string[] {
  return [`Attention: ${a.title}`, ...a.details.map((d) => `- ${d}`)];
}

export const FINDING = z.object({
  runId: z.string(),
  severity: z.string(),
  title: z.string(),
  detail: z.string().optional(),
  file: z.string().optional(),
  line: z.number().optional(),
});

export function withoutSource<T extends Finding>({ source: _source, ...rest }: T): Omit<T, 'source'> {
  return rest;
}

export function findingLine(f: Pick<Finding, 'severity' | 'title' | 'detail' | 'file' | 'line'>): string {
  const place = f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : '';
  const detail = f.detail ? `: ${oneLine(f.detail, 300)}` : '';
  return `[${f.severity}] ${f.title}${place}${detail}`;
}

export const FULL_LOG = z
  .boolean()
  .default(false)
  .describe('Show tool inputs and outputs. Use it to see what the agent did, with grep or a small tail.');

export function omittedNote(omitted: number | undefined): string {
  if (!omitted) return '';
  return ` The ${omitted} oldest event(s) are left out (limit ${MAX_FULL_LOG_CHARS} characters). Use grep to find them.`;
}
