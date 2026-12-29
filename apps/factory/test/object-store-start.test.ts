import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import { Redactor, RunEventLog, runLogPath } from '../src/events/log';
import { readStoredLog } from '../src/events/run-log-store';
import { withShownEvidence } from '../src/http/shown-evidence';
import { uploadLocalFiles } from '../src/startup/upload-local';
import { openObjectStore } from '../src/storage/check';
import type { Deps } from '../src/temporal/deps';
import { screenshotUploader } from '../src/temporal/screenshots';
import { FileObjectStore } from '../src/storage/file-store';
import { screenshotKey } from '../src/storage/keys';
import type { ObjectStore } from '../src/storage/object-store';
import { runRow } from './helpers/typed-fakes';
import { memoryObjects } from './helpers/memory-objects';

const SECRET = 'very-secret-value';
const redactor = new Redactor(['S'], { S: SECRET });
const config = { dataDir: '/data', storage: { type: 's3' as const, s3: { bucket: 'b', region: 'r' } } };
const open = (store: ObjectStore) => openObjectStore(config, {}, redactor, async () => store);
const denied = async (): Promise<never> => {
  throw Object.assign(new Error(`Access Denied for ${SECRET}`), { name: 'AccessDenied' });
};

describe('the test of the object store at the start', () => {
  it('leaves no object in a store that works', async () => {
    const memory = memoryObjects();
    await expect(open(memory.store)).resolves.toBe(memory.store);
    expect(memory.objects.size).toBe(0);
  });

  it.each([
    ['write', { put: denied }],
    ['read', { get: denied }],
    [
      'list',
      {
        list: () => ({ [Symbol.asyncIterator]: () => ({ next: denied }) }),
      },
    ],
    ['delete', { delete: denied }],
  ])('stops the start when "%s" is denied, with no secret in the reason', async (operation, broken) => {
    const failed = open({ ...memoryObjects().store, ...broken });
    await expect(failed).rejects.toThrow(
      `Object store (s3, bucket b): ${operation}: AccessDenied: Access Denied for ***`,
    );
  });

  it('stops the start when a missing object gives an error', async () => {
    const memory = memoryObjects();
    const store: ObjectStore = {
      ...memory.store,
      get: async (key) => (memory.objects.has(key) ? memory.store.get(key) : denied()),
    };
    await expect(open(store)).rejects.toThrow(/read of a deleted object: AccessDenied/);
  });

  it('stops the start when the store cannot be made', async () => {
    const make = async (): Promise<never> => {
      throw new Error('needs AZURE_TENANT_ID');
    };
    await expect(openObjectStore(config, {}, redactor, make)).rejects.toThrow(/make: needs AZURE_TENANT_ID/);
  });
});

describe('the loss of dataDir with a remote store', () => {
  it('keeps the logs and the screenshots readable', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lost-data-'));
    const shot = `${'a'.repeat(64)}.png`;
    new RunEventLog(runLogPath(dataDir, 5, 'run-1'), 5, 'run-1', redactor).emit('agent', {
      type: 'run.finished',
      outcome: 'succeeded',
      durationMs: 1,
      usage: ZERO_USAGE,
    });
    await new FileObjectStore(dataDir).put(screenshotKey(5, shot), Buffer.from('png'));
    const { store } = memoryObjects();
    await uploadLocalFiles({ dataDir, objects: store, redactor });
    rmSync(dataDir, { recursive: true, force: true });

    expect(await readStoredLog(store, 5, 'run-1')).toContain('run.finished');
    expect(await store.get(screenshotKey(5, shot))).toEqual(Buffer.from('png'));
    const [run] = await withShownEvidence(store, 5, [{ ...runRow(), evidence: `![A](screenshots/${shot})` }]);
    expect(run?.evidence).toBe(`![A](/api/tasks/5/screenshots/${shot})`);
    const deps = {
      objects: store,
      redactor,
      store: { screenshots: { url: async () => null, save: async () => {} } },
      codeHost: { uploadAttachment: async () => 'https://github.test/asset' },
    } as unknown as Deps;
    const uploader = screenshotUploader(deps, { repo: 'o/a' } as never, 'factory');
    const published = await uploader.publish({ taskId: 5, runId: 'run-1' }, `![A](screenshots/${shot})`);
    expect(published.text).toBe('![A](https://github.test/asset)');
  });
});
