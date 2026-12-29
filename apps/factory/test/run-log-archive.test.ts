import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import type { RunWithNoEnd } from '../src/db/run-logs';
import type { Store } from '../src/db/store';
import { parseEvents, Redactor, RunEventLog, runLogPath } from '../src/events/log';
import { RunLogArchive } from '../src/events/run-log-archive';
import { readRunLog } from '../src/events/run-log-store';
import { RunLogWriter } from '../src/events/run-log-writer';
import { closeLogsWithNoEnd } from '../src/startup/cleanup';
import { importRunLogs } from '../src/startup/import-run-logs';
import { FileObjectStore } from '../src/storage/file-store';
import type { ObjectStore } from '../src/storage/object-store';
import { closeInterruptedLogs } from '../src/temporal/open-run';
import { memoryObjects } from './helpers/memory-objects';
import { memoryRunLogs } from './helpers/memory-run-logs';

const RUN = 'run-1';
const KEY = `runs/5/${RUN}.jsonl`;
const redactor = new Redactor([]);
const newDir = () => mkdtempSync(join(tmpdir(), 'run-log-archive-'));
const textOf = (bytes: Uint8Array | null | undefined) => Buffer.from(bytes ?? []).toString();
const typesOf = (text: string) => parseEvents(text.split('\n')).map((e) => e.type);

async function write(logs: ReturnType<typeof memoryRunLogs>, finished = true) {
  const seq = (await logs.repo.position(RUN))?.lastSeq;
  const writer = new RunLogWriter(logs.repo, { taskId: 5, runId: RUN, redactor, seq });
  writer.emit('factory', { type: 'log', level: 'info', text: 'one' });
  if (finished)
    writer.emit('factory', { type: 'run.finished', outcome: 'succeeded', durationMs: 1, usage: ZERO_USAGE });
  await writer.flush();
}

function archiveOf(logs: ReturnType<typeof memoryRunLogs>, objects: ObjectStore) {
  return new RunLogArchive({ runLogs: logs.repo }, objects, redactor, []);
}

describe('RunLogArchive', () => {
  it.each(['file', 'azure-blob'] as const)('moves a log to one file of the %s store', async (type) => {
    const dir = newDir();
    const objects = type === 'file' ? new FileObjectStore(dir) : memoryObjects(type).store;
    const logs = memoryRunLogs();
    await write(logs);
    expect(existsSync(join(dir, KEY))).toBe(false);
    const text = logs.text(RUN);
    await archiveOf(logs, objects).upload(5, RUN);
    expect(textOf(await objects.get(KEY))).toBe(text);
    expect(logs.rows).toHaveLength(0);
  });

  it('keeps the chunks readable while the store is down, and a later pass uploads them', async () => {
    const memory = memoryObjects('s3');
    let down = true;
    const objects: ObjectStore = {
      ...memory.store,
      put: async (...a) => {
        if (down) throw new Error('down');
        await memory.store.put(...a);
      },
    };
    const logs = memoryRunLogs();
    logs.repo.finishedRuns = async () => [{ runId: RUN, taskId: 5 }];
    await write(logs);
    const archive = archiveOf(logs, objects);
    expect(await archive.upload(5, RUN)).toBe(false);
    const run = { id: RUN, taskId: 5, logPath: null };
    expect(typesOf((await readRunLog({ runLogs: logs.repo }, objects, run)) ?? '')).toEqual(['log', 'run.finished']);
    down = false;
    await archive.retryAll();
    expect(logs.rows).toHaveLength(0);
    expect(typesOf(textOf(memory.objects.get(KEY)))).toEqual(['log', 'run.finished']);
  });

  it('writes the same file again when the deletion failed after the upload', async () => {
    const memory = memoryObjects('s3');
    const logs = memoryRunLogs();
    await write(logs);
    const remove = logs.repo.removeUpTo.bind(logs.repo);
    logs.repo.removeUpTo = async () => {
      throw new Error('the database is down');
    };
    const archive = archiveOf(logs, memory.store);
    expect(await archive.upload(5, RUN)).toBe(false);
    const first = textOf(memory.objects.get(KEY));
    logs.repo.removeUpTo = remove;
    await archive.upload(5, RUN);
    expect(textOf(memory.objects.get(KEY))).toBe(first);
    expect(logs.rows).toHaveLength(0);
  });

  it('has an event that was added during the upload in the file before it deletes the chunks', async () => {
    const memory = memoryObjects('s3');
    const logs = memoryRunLogs();
    await write(logs);
    let added = false;
    const objects: ObjectStore = {
      ...memory.store,
      put: async (...a) => {
        await memory.store.put(...a);
        if (added) return;
        added = true;
        await write(logs, false);
      },
    };
    await archiveOf(logs, objects).upload(5, RUN);
    expect(typesOf(textOf(memory.objects.get(KEY)))).toEqual(['log', 'run.finished', 'log']);
    expect(logs.rows).toHaveLength(0);
  });
});

describe('RunLogArchive.schedule', () => {
  it('makes a pass at the start and each 5 minutes, ends a pass after 3 failed runs, and stops', async () => {
    const logs = memoryRunLogs();
    const runs = [1, 2, 3, 4, 5].map((n) => ({ runId: `run-${n}`, taskId: 5 }));
    for (const { runId } of runs) {
      const writer = new RunLogWriter(logs.repo, { taskId: 5, runId, redactor });
      writer.emit('factory', { type: 'run.finished', outcome: 'succeeded', durationMs: 1, usage: ZERO_USAGE });
      await writer.flush();
    }
    logs.repo.finishedRuns = async () => runs;
    let puts = 0;
    const objects: ObjectStore = {
      ...memoryObjects('s3').store,
      put: async () => {
        puts++;
        throw new Error('down');
      },
    };
    vi.useFakeTimers();
    try {
      const stop = archiveOf(logs, objects).schedule();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts).toBe(3);
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
      expect(puts).toBe(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(puts).toBe(6);
      stop();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(puts).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a log with no end', () => {
  it('keeps its events and gets run.finished one time when its run is interrupted', async () => {
    const logs = memoryRunLogs();
    await write(logs, false);
    const run = { runId: RUN, taskId: 5 };
    await closeInterruptedLogs([run], { store: { runLogs: logs.repo }, redactor });
    await closeInterruptedLogs([run], { store: { runLogs: logs.repo }, redactor });
    expect(typesOf(logs.text(RUN))).toEqual(['log', 'run.finished']);
    expect(logs.text(RUN)).toContain('"outcome":"interrupted"');
  });

  it('gets run.finished from the row of an ended run at the start', async () => {
    const logs = memoryRunLogs();
    await write(logs, false);
    const ended: RunWithNoEnd = {
      runId: RUN,
      taskId: 5,
      state: 'failed',
      usage: ZERO_USAGE,
      error: 'boom',
      durationMs: 7,
    };
    logs.repo.runsWithNoEnd = async () => [ended];
    await closeLogsWithNoEnd({ store: { runLogs: logs.repo }, redactor });
    expect(parseEvents(logs.text(RUN).split('\n')).at(-1)).toMatchObject({
      seq: 2,
      type: 'run.finished',
      outcome: 'failed',
      error: 'boom',
      durationMs: 7,
    });
  });
});

describe('importRunLogs', () => {
  function localLog() {
    const dataDir = newDir();
    const path = runLogPath(dataDir, 5, RUN);
    const old = new RunEventLog(path, 5, RUN, redactor);
    old.emit('factory', { type: 'log', level: 'info', text: 'one ghp_secret_value_123' });
    const line = readFileSync(path, 'utf8');
    writeFileSync(path, `${line}${line}{"seq":2,"ty`);
    const logs = memoryRunLogs();
    logs.repo.activeRuns = async () => [{ runId: RUN, taskId: 5 }];
    logs.repo.importLog = async (_id, chunks) => {
      if (!logs.rows.length) logs.rows.push(...chunks);
    };
    const run = () =>
      importRunLogs({
        dataDir,
        store: { runLogs: logs.repo } as Store,
        redactor: new Redactor(['T'], { T: 'ghp_secret_value_123' }),
      });
    return { path, logs, run };
  }

  it('moves the complete lines one time, redacted, also when an earlier start kept the file', async () => {
    const { path, logs, run } = localLog();
    const file = readFileSync(path, 'utf8');
    await run();
    expect(existsSync(path)).toBe(false);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
    await run();
    expect(existsSync(path)).toBe(false);
    expect(typesOf(logs.text(RUN))).toEqual(['log']);
    expect(logs.text(RUN)).not.toContain('ghp_secret_value_123');
  });

  it('keeps the file and stops when the database gives an error', async () => {
    const { path, logs, run } = localLog();
    logs.repo.importLog = async () => {
      throw new Error('the database is down');
    };
    await expect(run()).rejects.toThrow(/the database is down/);
    expect(existsSync(path)).toBe(true);
  });
});

describe('readRunLog', () => {
  it.each([
    ['has no log', async () => null],
    [
      'gives an error',
      async () => {
        throw new Error('down');
      },
    ],
  ])('reads a finished local file whose upload failed when the store %s', async (_name, get) => {
    const path = join(newDir(), 'run.jsonl');
    writeFileSync(path, 'local\n');
    const objects = { ...memoryObjects('s3').store, get };
    const run = { id: RUN, taskId: 5, logPath: path };
    expect(await readRunLog({ runLogs: memoryRunLogs().repo }, objects, run)).toBe('local\n');
  });
});
