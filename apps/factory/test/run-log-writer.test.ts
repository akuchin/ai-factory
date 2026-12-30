import type { Context } from '@temporalio/activity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import { RunLogConflictError } from '../src/db/run-logs';
import { parseEvents, Redactor } from '../src/events/log';
import { RUN_LOG_LIMITS, RunLogWriter, type RunLogWriterOptions } from '../src/events/run-log-writer';
import { runProcess } from '../src/process';
import { classifyAbort, makeFinish, startControl } from '../src/temporal/run-control';
import { memoryRunLogs } from './helpers/memory-run-logs';

const RUN = 'run-1';

function setup(o: Partial<RunLogWriterOptions> = {}, logs = memoryRunLogs()) {
  const writer = new RunLogWriter(logs.repo, { taskId: 1, runId: RUN, redactor: new Redactor([]), ...o });
  const add = (text: string, streamLine?: number) =>
    writer.emit('agent', { type: 'log', level: 'info', text, ...(streamLine ? { streamLine } : {}) });
  const events = () => parseEvents(logs.text(RUN).split('\n'));
  const texts = () => events().map((e) => (e.type === 'log' ? e.text : e.type));
  return { logs, writer, add, events, texts };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('RunLogWriter batches', () => {
  it('writes one batch after the time limit, and nothing with no new events', async () => {
    const { logs, add } = setup();
    add('a');
    add('b');
    await vi.advanceTimersByTimeAsync(RUN_LOG_LIMITS.batchMs - 1);
    expect(logs.rows).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(logs.rows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * RUN_LOG_LIMITS.batchMs);
    expect(logs.rows).toHaveLength(1);
  });

  it('writes at the size limit before the time limit', async () => {
    const { logs, add } = setup({ limits: { batchBytes: 100 } });
    add('x'.repeat(200));
    expect(logs.rows).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(logs.rows).toHaveLength(1);
  });

  it('keeps all events of one output line in one chunk, so a new writer loses none', async () => {
    const { logs, writer, add } = setup({ limits: { batchBytes: 300 } });
    for (const line of [1, 2, 3]) for (let i = 0; i < 5; i++) add(`${line}-${i}`, line);
    const flushed = writer.flush();
    await vi.advanceTimersByTimeAsync(0);
    await flushed;
    const lines = logs.rows.map((c) => parseEvents(c.events.split('\n')).map((e) => e.streamLine));
    expect(logs.rows.length).toBeGreaterThan(1);
    for (const line of [1, 2, 3]) expect(lines.filter((l) => l.includes(line))).toHaveLength(1);
    expect((await logs.repo.position(RUN))?.lastStreamLine).toBe(3);
  });

  it('does not add an event a second time when the answer of a committed batch is lost', async () => {
    const logs = memoryRunLogs();
    const append = logs.repo.append.bind(logs.repo);
    let lost = true;
    logs.repo.append = async (chunk) => {
      await append(chunk);
      if (lost) {
        lost = false;
        throw new Error('the connection is lost');
      }
    };
    const { writer, add, texts } = setup({}, logs);
    add('a');
    const flushed = writer.flush();
    await vi.advanceTimersByTimeAsync(RUN_LOG_LIMITS.retryMaxMs);
    await flushed;
    add('b');
    const second = writer.flush();
    await vi.advanceTimersByTimeAsync(0);
    await second;
    expect(texts()).toEqual(['a', 'b']);
  });

  it('keeps the events with their first time while the database is down', async () => {
    const logs = memoryRunLogs();
    const append = logs.repo.append.bind(logs.repo);
    let down = true;
    logs.repo.append = async (chunk) => {
      if (down) throw new Error('down');
      await append(chunk);
    };
    const { add, events, texts } = setup({}, logs);
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    add('a');
    await vi.advanceTimersByTimeAsync(60_000);
    add('b');
    down = false;
    await vi.advanceTimersByTimeAsync(RUN_LOG_LIMITS.retryMaxMs + RUN_LOG_LIMITS.batchMs);
    expect(texts()).toEqual(['a', 'b']);
    expect(events()[0]?.ts).toBe('2030-01-01T00:00:00.000Z');
  });

  it('stops with a conflict and changes no stored chunk', async () => {
    const first = setup();
    first.add('a');
    const flushed = first.writer.flush();
    await vi.advanceTimersByTimeAsync(0);
    await flushed;
    const second = setup({}, first.logs);
    second.add('b');
    const failed = expect(second.writer.flush()).rejects.toBeInstanceOf(RunLogConflictError);
    await vi.advanceTimersByTimeAsync(0);
    await failed;
    expect(first.texts()).toEqual(['a']);
  });

  it('asks the reader to wait at the memory limit until the memory is below the low limit', async () => {
    const { writer, add, texts } = setup({ limits: { stopBytes: 300, resumeBytes: 200, batchBytes: 10_000 } });
    add('a');
    expect(writer.waitForLog()).toBeNull();
    add('x'.repeat(400));
    let free = false;
    void writer.waitForLog()?.then(() => (free = true));
    await vi.advanceTimersByTimeAsync(RUN_LOG_LIMITS.batchMs - 1);
    expect(free).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(free).toBe(true);
    expect(texts()).toHaveLength(2);
  });
});

describe('a process with a full log', () => {
  const lines = 20_000;
  const script = `for (let i = 0; i < ${lines}; i++) console.log('line ' + i)`;

  it.each([
    ['the wait ends', false],
    ['the run is aborted', true],
  ])('reads no more lines until %s', async (_name, aborts) => {
    vi.useRealTimers();
    const abort = new AbortController();
    let release = () => {};
    const wait = new Promise<void>((resolve) => (release = resolve));
    let full = true;
    let seen = 0;
    const run = runProcess(process.execPath, ['-e', script], {
      signal: abort.signal,
      onStdout: () => seen++,
      pauseOutput: () => (full ? wait : null),
    });
    await vi.waitFor(() => expect(seen).toBeGreaterThan(0));
    const held = seen;
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toBe(held);
    expect(held).toBeLessThan(lines);
    if (aborts) abort.abort();
    else {
      full = false;
      release();
    }
    const result = await run;
    expect(result.aborted).toBe(aborts);
    if (!aborts) expect(seen).toBe(lines);
  });
});

describe('the writes of a run', () => {
  const step = { maxSeconds: 3600, maxCostUsd: 100 } as never;

  function control(append?: () => Promise<void>) {
    const logs = memoryRunLogs();
    if (append) logs.repo.append = append;
    const cancel = new AbortController();
    const ctx = {
      cancellationSignal: cancel.signal,
      cancellationDetails: { cancelRequested: false },
      heartbeat: () => {},
    } as unknown as Context;
    const t = setup({}, logs);
    const c = startControl(ctx, step, t.writer, RUN);
    const state: string[] = [];
    const store = {
      runs: { finishRun: async () => void state.push(logs.text(RUN)) },
    };
    const finish = makeFinish(store, RUN, c, 1, undefined);
    return { ...t, c, cancel, state, finish };
  }

  it('are stored before the state of the run changes, and run.finished after it', async () => {
    const t = control();
    t.c.emit('factory', { type: 'log', level: 'info', text: 'last words' });
    const done = t.finish('succeeded', 'succeeded', { usage: ZERO_USAGE });
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect(t.state[0]).toContain('last words');
    expect(t.texts()).toEqual(['last words', 'run.finished']);
    t.c.dispose();
  });

  it('are stored before the run is detached', async () => {
    const t = control();
    t.c.emit('factory', { type: 'log', level: 'info', text: 'last words' });
    t.c.stop('shutdown');
    let atDetach = '';
    const verdict = expect(
      classifyAbort(step, t.c, new Error('aborted'), null, t.finish, async () => {
        atDetach = t.logs.text(RUN);
      }),
    ).rejects.toMatchObject({ type: 'WorkerShutdown' });
    await vi.advanceTimersByTimeAsync(10);
    await verdict;
    expect(atDetach).toContain('last words');
    t.c.dispose();
  });

  it('wait with no limit with no abort, and 5 seconds in total after one', async () => {
    const t = control(() => new Promise<void>(() => {}));
    t.c.emit('factory', { type: 'log', level: 'info', text: 'a' });
    let ended = 0;
    const save = () => t.c.saveLog().then(() => ended++);
    void save();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ended).toBe(0);
    t.cancel.abort();
    await vi.advanceTimersByTimeAsync(4999);
    expect(ended).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(1);
    void save();
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(2);
    t.c.dispose();
  });

  it('of an attempt with a conflict do not change the run, and Temporal can try again', async () => {
    const t = control(async () => {
      throw new RunLogConflictError(RUN);
    });
    t.c.emit('factory', { type: 'log', level: 'info', text: 'a' });
    await vi.advanceTimersByTimeAsync(RUN_LOG_LIMITS.batchMs);
    expect(t.c.reason()).toBe('log_conflict');
    let detached = false;
    const verdict = classifyAbort(step, t.c, new Error('aborted'), null, t.finish, async () => {
      detached = true;
    });
    await expect(verdict).rejects.toMatchObject({ type: 'RunLogConflict', nonRetryable: false });
    expect([t.state, detached]).toEqual([[], false]);
    t.c.dispose();
  });
});
