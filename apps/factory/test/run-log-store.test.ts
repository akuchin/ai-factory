import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import { Redactor, RunEventLog, runLogPath } from '../src/events/log';
import {
  archiveRunLog,
  azureBlobRunLogStore,
  fileRunLogStore,
  makeRunLogStore,
  type RunLogStore,
} from '../src/events/run-log-store';
import { archiveFinishedLogs } from '../src/startup/cleanup';
import { closeInterruptedLogs } from '../src/temporal/agent-step';
import { azureCredential } from '../src/runner/azure-credential';

const finish = (log: RunEventLog) =>
  log.emit('agent', { type: 'run.finished', outcome: 'succeeded', durationMs: 1, usage: ZERO_USAGE });

function fakeStore(fails = 0) {
  const uploads: { taskId: number; runId: string; text: string }[] = [];
  let tries = 0;
  const store: RunLogStore = {
    upload: async (taskId, runId, path) => {
      tries++;
      if (tries <= fails) throw new Error('azure is down');
      uploads.push({ taskId, runId, text: readFileSync(path, 'utf8') });
    },
    read: async () => null,
  };
  return { store, uploads, tries: () => tries };
}

const setup = (redactor = new Redactor([])) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'run-log-store-'));
  const path = runLogPath(dataDir, 5, 'run-1');
  return { dataDir, path, log: new RunEventLog(path, 5, 'run-1', redactor), redactor };
};
const target = (path: string) => ({ path, taskId: 5, runId: 'run-1' });

describe('archiveRunLog', () => {
  it('R8: uploads the file, then deletes it and the empty task folder', async () => {
    const { path, log, redactor } = setup();
    log.emit('agent', { type: 'log', level: 'info', text: 'one' });
    finish(log);
    const text = readFileSync(path, 'utf8');
    const fake = fakeStore();
    await archiveRunLog(fake.store, target(path), redactor, []);
    expect(fake.uploads).toEqual([{ taskId: 5, runId: 'run-1', text }]);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(path, '..'))).toBe(false);
  });

  it('R9: tries 3 times, keeps the file, and appends a warning', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    const fake = fakeStore(99);
    await archiveRunLog(fake.store, target(path), redactor, [1, 1]);
    expect(fake.tries()).toBe(3);
    const last = JSON.parse(readFileSync(path, 'utf8').trimEnd().split('\n').at(-1) as string);
    expect(last).toMatchObject({ type: 'log', level: 'warn' });
    expect(last.text).toContain('azure is down');
  });

  it('R8: succeeds on a later try', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    const fake = fakeStore(2);
    await archiveRunLog(fake.store, target(path), redactor, [1, 1]);
    expect(existsSync(path)).toBe(false);
  });

  it('R4: the file store keeps the file and calls nothing', async () => {
    const { path, log, redactor } = setup();
    finish(log);
    await archiveRunLog(fileRunLogStore, target(path), redactor, []);
    expect(existsSync(path)).toBe(true);
    expect(await fileRunLogStore.read(5, 'run-1')).toBeNull();
  });

  it('R12: the uploaded text has no secret value', async () => {
    const redactor = new Redactor(['T'], { T: 'ghp_secret_value_123' });
    const { path, log } = setup(redactor);
    log.emit('agent', { type: 'log', level: 'info', text: 'token ghp_secret_value_123' });
    finish(log);
    const fake = fakeStore();
    await archiveRunLog(fake.store, target(path), redactor, []);
    expect(fake.uploads[0]?.text).not.toContain('ghp_secret_value_123');
  });
});

describe('closeInterruptedLogs', () => {
  it('R10: uploads the log that ends with run.finished interrupted', async () => {
    const { path, log, redactor } = setup();
    log.emit('agent', { type: 'log', level: 'info', text: 'one' });
    const fake = fakeStore();
    await closeInterruptedLogs([path], redactor, fake.store);
    const last = JSON.parse(fake.uploads[0]?.text.trimEnd().split('\n').at(-1) as string);
    expect(last).toMatchObject({ type: 'run.finished', outcome: 'interrupted' });
  });
});

describe('archiveFinishedLogs', () => {
  it('R9b: uploads at the next start a log that has the upload warning', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    await archiveRunLog(fakeStore(99).store, target(path), redactor, [1, 1]);
    expect(existsSync(path)).toBe(true);
    const fake = fakeStore();
    await archiveFinishedLogs({ dataDir, runLogs: fake.store, redactor });
    expect(fake.uploads.map((u) => u.runId)).toEqual(['run-1']);
    expect(existsSync(path)).toBe(false);
  });

  it('R11: uploads the finished logs and keeps the logs of runs in progress', async () => {
    const { dataDir, path, log, redactor } = setup();
    finish(log);
    const openPath = runLogPath(dataDir, 5, 'run-2');
    new RunEventLog(openPath, 5, 'run-2', redactor).emit('agent', { type: 'log', level: 'info', text: 'x' });
    mkdirSync(join(dataDir, 'runs', 'other'), { recursive: true });
    writeFileSync(join(dataDir, 'runs', 'other', 'x.jsonl'), 'not json\n');
    const fake = fakeStore();
    await archiveFinishedLogs({ dataDir, runLogs: fake.store, redactor });
    expect(fake.uploads.map((u) => u.runId)).toEqual(['run-1']);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(openPath)).toBe(true);
  });
});

describe('azure blob store', () => {
  it('uploads with the NDJSON type and reads null for a missing blob', async () => {
    const calls: unknown[] = [];
    const store = azureBlobRunLogStore({
      account: 'a',
      container: 'c',
      credential: {},
      client: async (name) => ({
        uploadFile: async (p, o) => void calls.push([name, p, o]),
        downloadToBuffer: async () => {
          throw Object.assign(new Error('missing'), { statusCode: 404 });
        },
      }),
    });
    await store.upload(5, 'run-1', '/f');
    expect(calls).toEqual([['5/run-1.jsonl', '/f', { blobHTTPHeaders: { blobContentType: 'application/x-ndjson' } }]]);
    expect(await store.read(5, 'run-1')).toBeNull();
  });

  it('R6, R7: needs no AZURE_SUBSCRIPTION_ID and names a missing variable', () => {
    const env = { AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' };
    const config = { runLogs: { store: 'azure-blob' as const, azureBlob: { account: 'a', container: 'c' } } };
    expect(() => makeRunLogStore(config, env)).not.toThrow();
    expect(() => makeRunLogStore(config, { ...env, AZURE_TENANT_ID: '' })).toThrow(/AZURE_TENANT_ID/);
    expect(() => azureCredential({ ...env }, { user: 'x', extraEnv: ['AZURE_SUBSCRIPTION_ID'] })).toThrow(
      /AZURE_SUBSCRIPTION_ID/,
    );
    expect(makeRunLogStore({ runLogs: { store: 'file' } }, {})).toBe(fileRunLogStore);
  });
});
