import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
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
    const event = {
      v: EVENT_FORMAT_VERSION,
      seq: ++this.seq,
      ts: new Date().toISOString(),
      taskId: this.taskId,
      runId: this.runId,
      source,
      ...body,
    } as RunEvent;
    appendFileSync(
      this.path,
      `${JSON.stringify(event, (_k, v: unknown) => (typeof v === 'string' ? this.redactor.redact(v) : v))}\n`,
    );
    return event;
  };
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
  const last = lines[lines.length - 1];
  return !!last && last.includes('"run.finished"') && parseEvents([last])[0]?.type === 'run.finished';
}

export class LogTail {
  private offset = 0;
  private rest = '';
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  read(): Promise<RunEvent[]> {
    const next = this.pending.then(() => this.readOnce());
    this.pending = next.catch(() => undefined);
    return next;
  }

  private async readOnce(): Promise<RunEvent[]> {
    if (!existsSync(this.path)) return [];
    const fh = await open(this.path, 'r');
    try {
      const { size } = await fh.stat();
      if (size <= this.offset) return [];
      const buf = Buffer.alloc(size - this.offset);
      await fh.read(buf, 0, buf.length, this.offset);
      this.offset = size;
      const text = this.rest + buf.toString('utf8');
      const lines = text.split('\n');
      this.rest = lines.pop() ?? '';
      return parseEvents(lines);
    } finally {
      await fh.close();
    }
  }
}

export function lastStreamLine(path: string): number {
  if (!existsSync(path)) return 0;
  let max = 0;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.includes('"streamLine"')) continue;
    try {
      max = Math.max(max, (JSON.parse(line) as RunEvent).streamLine ?? 0);
    } catch {}
  }
  return max;
}
