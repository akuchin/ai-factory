import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { EVENT_FORMAT_VERSION, type EventBody, type EventSource, type RunEvent } from '@ai-factory/shared';

export function runLogPath(dataDir: string, taskId: number, runId: string): string {
  return join(dataDir, 'runs', String(taskId), `${runId}.jsonl`);
}

/** Replaces secret values with "***". Short values stay, because they give false matches. */
export class Redactor {
  private secrets: string[] = [];

  constructor(envNames: string[], env: NodeJS.ProcessEnv = process.env) {
    this.add(envNames.map((n) => env[n]).filter((v): v is string => typeof v === 'string'));
  }

  /** Adds more secret values, for example the values of a secret file at the start of a run. */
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

/**
 * Writes the events of one run to a JSON Lines file.
 * The writer sets the common fields: v, seq, ts, taskId, runId, source.
 */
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

  emit = (source: EventSource, body: EventBody): RunEvent => {
    const event = {
      v: EVENT_FORMAT_VERSION,
      seq: ++this.seq,
      ts: new Date().toISOString(),
      taskId: this.taskId,
      runId: this.runId,
      source,
      ...body,
    } as RunEvent;
    // Redact each string before JSON escapes it: the search then sees the original characters.
    // Synchronous append keeps the order of events and loses nothing at a crash after the call.
    appendFileSync(
      this.path,
      JSON.stringify(event, (_k, v: unknown) => (typeof v === 'string' ? this.redactor.redact(v) : v)) + '\n',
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

/**
 * Reads new complete lines from a growing file.
 * The live log uses it to follow a run.
 */
export class LogTail {
  private offset = 0;
  private rest = '';
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  /** Calls at the same time run one after the other, so no byte is read two times. */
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
      const events: RunEvent[] = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line) as RunEvent);
        } catch {
          // Skip a damaged line. The next lines can be correct.
        }
      }
      return events;
    } finally {
      await fh.close();
    }
  }
}
