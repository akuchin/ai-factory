import type { RunEvent } from '@ai-factory/shared';
import type { FactoryClient } from './client';

const IDLE_MS = 1000;
const MAX_EVENTS = 20000;
const MAX_LINE = 500;

export interface RunEvents {
  events: RunEvent[];
  finished: boolean;
}

export async function readRunEvents(client: FactoryClient, runId: string, idleMs = IDLE_MS): Promise<RunEvents> {
  const abort = new AbortController();
  const res = await client.stream(`/api/runs/${encodeURIComponent(runId)}/events?after=0`, abort.signal);
  const events: RunEvent[] = [];
  let finished = false;
  if (!res.body) return { events, finished };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (events.length < MAX_EVENTS && !finished) {
      const chunk = await nextChunk(reader, idleMs);
      if (chunk === 'idle' || chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut = buffer.indexOf('\n\n');
      while (cut >= 0 && !finished) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const parsed = parseBlock(block);
        if (parsed.event === 'end') finished = true;
        else if (parsed.event === 'message' && parsed.data) {
          const event = safeParse(parsed.data);
          if (event) events.push(event);
        }
        cut = buffer.indexOf('\n\n');
      }
    }
  } finally {
    abort.abort();
    reader.cancel().catch(() => undefined);
  }
  return { events, finished };
}

function nextChunk(reader: ReadableStreamDefaultReader<Uint8Array>, idleMs: number) {
  let timer: NodeJS.Timeout | undefined;
  const idle = new Promise<'idle'>((resolve) => {
    timer = setTimeout(() => resolve('idle'), idleMs);
  });
  return Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
}

function parseBlock(block: string): { event: string; data: string } {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  return { event, data: data.join('\n') };
}

function safeParse(text: string): RunEvent | null {
  try {
    return JSON.parse(text) as RunEvent;
  } catch {
    return null;
  }
}

const firstLine = (text: string) => text.split('\n', 1)[0] ?? '';

export function eventLine(e: RunEvent): string | null {
  const text = (() => {
    switch (e.type) {
      case 'log':
        return `[${e.level}] ${e.text}`;
      case 'message':
        return `${e.role}: ${e.text}`;
      case 'tool.call':
        return `tool ${e.name}`;
      case 'tool.result':
        return `result ${e.name}${e.ok ? '' : ' (failed)'}: ${firstLine(e.output)}`;
      case 'finding':
        return `finding [${e.finding.severity}] ${e.finding.title}`;
      case 'run.finished':
        return `run finished: ${e.outcome}${e.error ? `: ${e.error}` : ''}`;
      default:
        return null;
    }
  })();
  if (text === null) return null;
  const line = text.replace(/\s*\n\s*/g, ' ⏎ ');
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

export function selectLines(events: RunEvent[], opts: { tail: number; grep?: string }): string[] {
  const needle = opts.grep?.toLowerCase();
  const lines = events.map(eventLine).filter((l): l is string => l !== null);
  const matching = needle ? lines.filter((l) => l.toLowerCase().includes(needle)) : lines;
  return matching.slice(-opts.tail);
}
