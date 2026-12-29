import { readdirSync, rmSync, rmdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { oldRunLogKey, runLogKey } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage } from '../util';
import { type Redactor, RunEventLog } from './log';

export async function readStoredLog(objects: ObjectStore, taskId: number, runId: string): Promise<string | null> {
  try {
    let bytes = await objects.get(runLogKey(taskId, runId));
    if (bytes === null && objects.type !== 'file') bytes = await objects.get(oldRunLogKey(taskId, runId));
    return bytes === null ? null : Buffer.from(bytes).toString('utf8');
  } catch (err) {
    // why: an SDK error can have statusCode 4xx, and the error handler of the dashboard sends such a message.
    throw new Error(`Cannot read the object store: ${errorMessage(err)}`);
  }
}

const RETRY_WAITS_MS = [1000, 4000];

export async function withRetries(work: () => Promise<void>, waitsMs: number[] = RETRY_WAITS_MS): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= waitsMs.length) throw err;
      await new Promise((r) => setTimeout(r, waitsMs[attempt]));
    }
  }
}

export async function archiveRunLog(
  objects: ObjectStore | undefined,
  log: { path: string; taskId: number; runId: string },
  redactor: Redactor,
  waitsMs?: number[],
): Promise<boolean> {
  if (!objects || objects.type === 'file') return true;
  try {
    await withRetries(async () => {
      await objects.put(runLogKey(log.taskId, log.runId), await readFile(log.path), 'application/x-ndjson');
    }, waitsMs);
  } catch (err) {
    new RunEventLog(log.path, log.taskId, log.runId, redactor).emit('factory', {
      type: 'log',
      level: 'warn',
      text: `Cannot upload the run log to the object store: ${errorMessage(err)}. The next start of the factory tries again.`,
    });
    return false;
  }
  rmSync(log.path, { force: true });
  removeIfEmpty(dirname(log.path));
  return true;
}

export function removeIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {}
}
