import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EVENT_FORMAT_VERSION, type EmitBody, type EventSource, type RunEvent } from '@ai-factory/shared';

export function runLogPath(dataDir: string, taskId: number, runId: string): string {
  return join(dataDir, 'runs', String(taskId), `${runId}.jsonl`);
}

export class Redactor {
  private secrets: string[] = [];

  constructor(envNames: string[], env: NodeJS.ProcessEnv = process.env) {
    this.add(envNames.map((n) => env[n]).filter((v): v is string => typeof v === 'string'));
  }

  add(values: string[]): void {
    const all = new Set([...this.secrets, ...values.filter((v) => v.length >= 8)]);
    this.secrets = [...all].sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    let out = text;
    for (const s of this.secrets) out = out.split(s).join('***');
    return out;
  }
}

export class RunEventLog {
  private seq: number;

  constructor(
    readonly path: string,
    private readonly taskId: number,
    private readonly runId: string,
    private readonly redactor: Redactor,
  ) {
    mkdirSync(dirname(path), { recursive: true });
    this.seq = existsSync(path) ? lastSeq(path) : 0;
  }

  emit = (source: EventSource, body: EmitBody): RunEvent => {
    const event = newEvent(++this.seq, this.taskId, this.runId, source, body);
    appendFileSync(this.path, `${eventLine(event, this.redactor)}\n`);
    return event;
  };

  flush(): Promise<void> {
    return Promise.resolve();
  }

  waitForLog(): null {
    return null;
  }
}

export function newEvent(seq: number, taskId: number, runId: string, source: EventSource, body: EmitBody): RunEvent {
  return { v: EVENT_FORMAT_VERSION, seq, ts: new Date().toISOString(), taskId, runId, source, ...body } as RunEvent;
}

export function eventLine(event: RunEvent, redactor: Redactor): string {
  return JSON.stringify(event, (_k, v: unknown) => (typeof v === 'string' ? redactor.redact(v) : v));
}

function lastSeq(path: string): number {
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  const last = lines[lines.length - 1];
  if (!last) return 0;
  try {
    return (JSON.parse(last) as RunEvent).seq;
  } catch {
    return lines.length;
  }
}

export function parseEvents(lines: string[]): RunEvent[] {
  const events: RunEvent[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as RunEvent);
    } catch {}
  }
  return events;
}

export function endsFinished(path: string): boolean {
  if (!existsSync(path)) return false;
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  return lines.some((line) => line.includes('"run.finished"') && parseEvents([line])[0]?.type === 'run.finished');
}
