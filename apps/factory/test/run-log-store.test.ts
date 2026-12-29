import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import { Redactor, RunEventLog, runLogPath } from '../src/events/log';
import { archiveRunLog, readStoredLog } from '../src/events/run-log-store';
import { uploadLocalFiles } from '../src/startup/upload-local';
import { FileObjectStore } from '../src/storage/file-store';
import { screenshotKey } from '../src/storage/keys';
import type { ObjectStore } from '../src/storage/object-store';
import { closeInterruptedLogs } from '../src/temporal/open-run';
import { memoryObjects } from './helpers/memory-objects';

const SHOT = `${'a'.repeat(64)}.png`;

const finish = (log: RunEventLog) =>
  log.emit('agent', { type: 'run.finished', outcome: 'succeeded', durationMs: 1, usage: ZERO_USAGE });

function failingStore(fails: (key: string, tries: number) => boolean) {
  const memory = memoryObjects();
  let tries = 0;
  const store: ObjectStore = {
    ...memory.store,
    put: async (key, body, type) => {
      tries++;
      if (fails(key, tries)) throw new Error('the store is down');
      await memory.store.put(key, body, type);
    },
  };
  return { ...memory, store, tries: () => tries };
}

const setup = (redactor = new Redactor([])) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'run-log-store-'));
  const path = runLogPath(dataDir, 5, 'run-1');
  return { dataDir, path, log: new RunEventLog(path, 5, 'run-1', redactor), redactor };
};
const target = (path: string) => ({ path, taskId: 5, runId: 'run-1' });
const lastEvent = (text: string) => JSON.parse(text.trimEnd().split('\n').at(-1) as string);
const textOf = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? []).toString();

describe('archiveRunLog', () => {
  it('uploads the file under runs/, then deletes it and the empty task folder', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    const text = readFileSync(path, 'utf8');
    const memory = memoryObjects();
    await archiveRunLog(memory.store, target(path), redactor, []);
    expect(textOf(memory.objects.get('runs/5/run-1.jsonl'))).toBe(text);
    expect(memory.contentTypes.get('runs/5/run-1.jsonl')).toBe('application/x-ndjson');
    expect(existsSync(join(path, '..'))).toBe(false);
  });

  it('tries 3 times, keeps the file, and appends a warning', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    const failing = failingStore(() => true);
    await archiveRunLog(failing.store, target(path), redactor, [1, 1]);
    expect(failing.tries()).toBe(3);
    const last = lastEvent(readFileSync(path, 'utf8'));
    expect(last).toMatchObject({ type: 'log', level: 'warn' });
    expect(last.text).toContain('the store is down');
  });

  it('succeeds on a later try', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    await archiveRunLog(failingStore((_k, n) => n < 3).store, target(path), redactor, [1, 1]);
    expect(existsSync(path)).toBe(false);
  });

  it('keeps the file with the file store', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    const text = readFileSync(path, 'utf8');
    await archiveRunLog(new FileObjectStore(dataDir), target(path), redactor, []);
    expect(readFileSync(path, 'utf8')).toBe(text);
  });

  it('uploads no secret value', async () => {
    const redactor = new Redactor(['T'], { T: 'ghp_secret_value_123' });
    const { path, log } = setup(redactor);
    log.emit('agent', { type: 'log', level: 'info', text: 'token ghp_secret_value_123' });
    const memory = memoryObjects();
    await archiveRunLog(memory.store, target(path), redactor, []);
    expect(textOf(memory.objects.get('runs/5/run-1.jsonl'))).not.toContain('ghp_secret_value_123');
  });

  it('uploads an interrupted log with its run.finished', async () => {
    const { path, log, redactor } = setup();
    log.emit('agent', { type: 'log', level: 'info', text: 'one' });
    const memory = memoryObjects();
    await closeInterruptedLogs([path], redactor, memory.store);
    const last = lastEvent(textOf(memory.objects.get('runs/5/run-1.jsonl')));
    expect(last).toMatchObject({ type: 'run.finished', outcome: 'interrupted' });
  });
});

describe('readStoredLog', () => {
  it('reads the new key first, then the old key', async () => {
    const memory = memoryObjects('azure-blob', { '5/run-1.jsonl': 'old', '5/run-2.jsonl': 'old' });
    await memory.store.put('runs/5/run-2.jsonl', Buffer.from('new'), 'text/plain');
    expect(await readStoredLog(memory.store, 5, 'run-1')).toBe('old');
    expect(await readStoredLog(memory.store, 5, 'run-2')).toBe('new');
    expect(await readStoredLog(memory.store, 5, 'run-3')).toBeNull();
  });

  it('does not read the old key when the new key gives an error', async () => {
    const memory = memoryObjects('s3', { '5/run-1.jsonl': 'old' });
    const store: ObjectStore = {
      ...memory.store,
      get: async (key) => {
        if (key.startsWith('runs/')) throw new Error('access denied');
        return memory.store.get(key);
      },
    };
    await expect(readStoredLog(store, 5, 'run-1')).rejects.toThrow(/access denied/);
  });
});

describe('uploadLocalFiles', () => {
  const addShot = (dataDir: string, name = SHOT) => {
    const path = join(dataDir, screenshotKey(5, name));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'png');
    return path;
  };

  it('uploads the finished logs and the screenshots, and a second start uploads nothing', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    const openPath = runLogPath(dataDir, 5, 'run-2');
    new RunEventLog(openPath, 5, 'run-2', redactor).emit('agent', { type: 'log', level: 'info', text: 'x' });
    const shot = addShot(dataDir);
    const other = addShot(dataDir, 'notes.txt');
    const memory = memoryObjects();
    await uploadLocalFiles({ dataDir, objects: memory.store, redactor });
    expect([...memory.objects.keys()].sort()).toEqual(['runs/5/run-1.jsonl', `screenshots/5/${SHOT}`]);
    expect(memory.contentTypes.get(`screenshots/5/${SHOT}`)).toBe('image/png');
    expect([path, shot, openPath, other].map((p) => existsSync(p))).toEqual([false, false, true, true]);
    const second = failingStore(() => true);
    await uploadLocalFiles({ dataDir, objects: second.store, redactor });
    expect(second.tries()).toBe(0);
  });

  it('keeps a file whose upload fails, and uploads it at the next start', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    const shot = addShot(dataDir);
    await uploadLocalFiles({ dataDir, objects: failingStore(() => true).store, redactor, waitsMs: [] });
    expect([existsSync(path), existsSync(shot)]).toEqual([true, true]);
    const memory = memoryObjects();
    await uploadLocalFiles({ dataDir, objects: memory.store, redactor });
    expect(memory.objects.size).toBe(2);
    rmSync(dataDir, { recursive: true });
  });

  it('stops after some failed files', async () => {
    const { dataDir, redactor } = setup();
    for (let i = 0; i < 40; i++) addShot(dataDir, `${i.toString(16).padStart(64, '0')}.png`);
    const failing = failingStore(() => true);
    await uploadLocalFiles({ dataDir, objects: failing.store, redactor, waitsMs: [] });
    expect(failing.tries()).toBeLessThan(40);
  });

  it('does nothing with the file store', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    await uploadLocalFiles({ dataDir, objects: new FileObjectStore(dataDir), redactor });
    expect(existsSync(path)).toBe(true);
  });
});
