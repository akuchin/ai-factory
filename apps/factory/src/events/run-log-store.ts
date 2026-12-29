import { existsSync, readdirSync, rmdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { RunLogRepository, StoredChunk } from '../db/run-logs';
import type { Store } from '../db/store';
import { oldRunLogKey, runLogKey } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage } from '../util';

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

export async function readChunks(
  runLogs: Pick<RunLogRepository, 'read'>,
  runId: string,
): Promise<{ text: string; lastSeq: number } | null> {
  const parts: string[] = [];
  let next = 1;
  for (let page = await runLogs.read(runId, next); page.length; page = await runLogs.read(runId, next)) {
    for (const chunk of page) parts.push(chunk.events);
    next = (page.at(-1) as StoredChunk).lastSeq + 1;
  }
  return parts.length ? { text: parts.join(''), lastSeq: next - 1 } : null;
}

export async function readRunLog(
  store: Pick<Store, 'runLogs'>,
  objects: ObjectStore,
  run: { id: string; taskId: number; logPath: string | null },
): Promise<string | null> {
  const chunks = await readChunks(store.runLogs, run.id);
  if (chunks) return chunks.text;
  const local = async () => (run.logPath && existsSync(run.logPath) ? await readFile(run.logPath, 'utf8') : null);
  try {
    return (await readStoredLog(objects, run.taskId, run.id)) ?? (await local());
  } catch (err) {
    const text = await local();
    if (text === null) throw err;
    return text;
  }
}

export function removeIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {}
}
