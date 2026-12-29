import { randomUUID } from 'node:crypto';
import type { EmitBody, EventSource, RunEvent } from '@ai-factory/shared';
import { type LogChunk, RunLogConflictError } from '../db/run-logs';
import { errorMessage, log } from '../util';
import { eventLine, newEvent, type Redactor } from './log';

export const RUN_LOG_LIMITS = {
  batchMs: 1000,
  batchBytes: 256 * 1024,
  stopBytes: 4 * 1024 * 1024,
  resumeBytes: 2 * 1024 * 1024,
  retryMinMs: 250,
  retryMaxMs: 5000,
};

export interface RunLog {
  emit(source: EventSource, body: EmitBody): unknown;
  flush(): Promise<void>;
  waitForLog(): Promise<void> | null;
  onConflict?(listener: () => void): void;
}

export interface LogLine {
  seq: number;
  text: string;
  bytes: number;
  streamLine?: number;
  finished: boolean;
}

export function logLine(event: RunEvent, redactor: Redactor): LogLine {
  const text = `${eventLine(event, redactor)}\n`;
  return {
    seq: event.seq,
    text,
    bytes: Buffer.byteLength(text),
    streamLine: event.streamLine,
    finished: event.type === 'run.finished',
  };
}

function batchEnd(lines: LogLine[], maxBytes: number): number {
  let end = 0;
  let bytes = 0;
  let streamLine: number | undefined;
  while (end < lines.length && bytes < maxBytes) {
    const line = lines[end++] as LogLine;
    bytes += line.bytes;
    streamLine = line.streamLine ?? streamLine;
  }
  if (streamLine === undefined) return end;
  for (let i = lines.length - 1; i >= end; i--) if (lines[i]?.streamLine === streamLine) return i + 1;
  return end;
}

const toChunk = (runId: string, writer: string, lines: LogLine[]): LogChunk => ({
  runId,
  writer,
  firstSeq: (lines[0] as LogLine).seq,
  lastSeq: (lines.at(-1) as LogLine).seq,
  lastStreamLine: lines.reduce((max, l) => Math.max(max, l.streamLine ?? 0), 0),
  finished: lines.some((l) => l.finished),
  events: lines.map((l) => l.text).join(''),
});

export function toChunks(runId: string, lines: LogLine[], maxBytes = RUN_LOG_LIMITS.batchBytes): LogChunk[] {
  const writer = randomUUID();
  const chunks: LogChunk[] = [];
  for (let start = 0; start < lines.length; ) {
    const rest = lines.slice(start);
    const end = batchEnd(rest, maxBytes);
    chunks.push(toChunk(runId, writer, rest.slice(0, end)));
    start += end;
  }
  return chunks;
}

interface Waiter {
  seq: number;
  resolve: () => void;
  reject: (err: Error) => void;
}

export interface RunLogWriterOptions {
  taskId: number;
  runId: string;
  redactor: Redactor;
  seq?: number;
  limits?: Partial<typeof RUN_LOG_LIMITS>;
}

export class RunLogWriter implements RunLog {
  private readonly id = randomUUID();
  private readonly limits: typeof RUN_LOG_LIMITS;
  private readonly queue: (LogLine & { at: number })[] = [];
  private bytes = 0;
  private seq: number;
  private committed: number;
  private due = 0;
  private writing = false;
  private abandoned = false;
  private timer: NodeJS.Timeout | null = null;
  private conflict: RunLogConflictError | null = null;
  private dropTold = false;
  private waiters: Waiter[] = [];
  private backlog: { wait: Promise<void>; release: () => void } | null = null;
  private conflictListener: () => void = () => undefined;

  constructor(
    private readonly chunks: { append(chunk: LogChunk): Promise<void> },
    private readonly o: RunLogWriterOptions,
  ) {
    this.limits = { ...RUN_LOG_LIMITS, ...o.limits };
    this.seq = o.seq ?? 0;
    this.committed = this.seq;
  }

  emit = (source: EventSource, body: EmitBody): void => {
    if (this.conflict) {
      if (!this.dropTold) log('run', `run ${this.o.runId}: ${this.conflict.message} The factory drops the new events.`);
      this.dropTold = true;
      return;
    }
    const event = newEvent(++this.seq, this.o.taskId, this.o.runId, source, body);
    const line = { ...logLine(event, this.o.redactor), at: Date.now() };
    this.queue.push(line);
    this.bytes += line.bytes;
    this.schedule();
  };

  flush(): Promise<void> {
    if (this.conflict) return Promise.reject(this.conflict);
    const seq = this.seq;
    if (this.committed >= seq) return Promise.resolve();
    const done = new Promise<void>((resolve, reject) => this.waiters.push({ seq, resolve, reject }));
    this.due = seq;
    if (!this.writing) this.arm(0);
    return done;
  }

  waitForLog(): Promise<void> | null {
    if (this.conflict || this.bytes < this.limits.stopBytes) return this.backlog?.wait ?? null;
    if (!this.backlog) {
      let release = () => {};
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.backlog = { wait, release };
    }
    return this.backlog.wait;
  }

  onConflict(listener: () => void): void {
    this.conflictListener = listener;
  }

  abandon(): void {
    this.abandoned = true;
    this.disarm();
  }

  private disarm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(ms: number): void {
    this.disarm();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.due = this.seq;
      void this.drain();
    }, ms);
    this.timer.unref?.();
  }

  private schedule(): void {
    const first = this.queue[0];
    if (this.writing || this.abandoned || !first) return;
    if (this.bytes >= this.limits.batchBytes) this.arm(0);
    else if (!this.timer) this.arm(Math.max(0, first.at + this.limits.batchMs - Date.now()));
  }

  private async drain(): Promise<void> {
    if (this.writing || this.conflict) return;
    this.writing = true;
    const waiting = () => {
      const first = this.queue[0];
      return first !== undefined && (first.seq <= this.due || this.bytes >= this.limits.batchBytes);
    };
    while (waiting()) {
      const lines = this.queue.slice(0, batchEnd(this.queue, this.limits.batchBytes));
      const chunk = toChunk(this.o.runId, this.id, lines);
      if (!(await this.write(chunk))) break;
      this.queue.splice(0, lines.length);
      this.bytes -= lines.reduce((sum, l) => sum + l.bytes, 0);
      this.committed = chunk.lastSeq;
      this.settle();
    }
    this.writing = false;
    this.schedule();
  }

  private settle(): void {
    for (const w of this.waiters) if (w.seq <= this.committed) w.resolve();
    this.waiters = this.waiters.filter((w) => w.seq > this.committed);
    if (this.backlog && this.bytes < this.limits.resumeBytes) {
      this.backlog.release();
      this.backlog = null;
    }
  }

  private async write(chunk: LogChunk): Promise<boolean> {
    let delay = this.limits.retryMinMs;
    let told = false;
    while (!this.abandoned) {
      try {
        await this.chunks.append(chunk);
        return true;
      } catch (err) {
        if (err instanceof RunLogConflictError) {
          this.stopForConflict(err);
          return false;
        }
        if (!told) log('run', this.o.redactor.redact(`run ${chunk.runId}: cannot write the log: ${errorMessage(err)}`));
        told = true;
        await new Promise((resolve) => setTimeout(resolve, delay).unref?.());
        delay = Math.min(delay * 2, this.limits.retryMaxMs);
      }
    }
    return false;
  }

  private stopForConflict(err: RunLogConflictError): void {
    this.conflict = err;
    this.disarm();
    this.queue.length = 0;
    this.bytes = 0;
    for (const w of this.waiters.splice(0)) w.reject(err);
    this.backlog?.release();
    this.backlog = null;
    this.conflictListener();
  }
}
