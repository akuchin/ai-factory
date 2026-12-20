import { readdirSync, rmSync, rmdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Config } from '../config';
import { azureCredential } from '../runner/azure-credential';
import { errorMessage } from '../util';
import { type Redactor, RunEventLog } from './log';

export interface RunLogStore {
  upload(taskId: number, runId: string, localPath: string): Promise<void>;
  read(taskId: number, runId: string): Promise<string | null>;
}

export const fileRunLogStore: RunLogStore = {
  upload: async () => {},
  read: async () => null,
};

interface BlobClientLike {
  uploadFile(path: string, options: { blobHTTPHeaders: { blobContentType: string } }): Promise<unknown>;
  downloadToBuffer(): Promise<Buffer>;
}

export function azureBlobRunLogStore(o: {
  account: string;
  container: string;
  credential: unknown;
  client?: (name: string) => Promise<BlobClientLike>;
}): RunLogStore {
  const blob =
    o.client ??
    (async (name: string) => {
      const { BlobServiceClient } = await import('@azure/storage-blob');
      const service = new BlobServiceClient(
        `https://${o.account}.blob.core.windows.net`,
        o.credential as ConstructorParameters<typeof BlobServiceClient>[1],
      );
      return service.getContainerClient(o.container).getBlockBlobClient(name);
    });
  const nameOf = (taskId: number, runId: string) => `${taskId}/${runId}.jsonl`;
  return {
    async upload(taskId, runId, localPath) {
      const client = await blob(nameOf(taskId, runId));
      await client.uploadFile(localPath, { blobHTTPHeaders: { blobContentType: 'application/x-ndjson' } });
    },
    async read(taskId, runId) {
      const client = await blob(nameOf(taskId, runId));
      try {
        return (await client.downloadToBuffer()).toString('utf8');
      } catch (err) {
        if ((err as { statusCode?: number }).statusCode === 404) return null;
        throw err;
      }
    },
  };
}

export function makeRunLogStore(config: Pick<Config, 'runLogs'>, env: NodeJS.ProcessEnv): RunLogStore {
  const { store, azureBlob } = config.runLogs;
  if (store === 'file' || !azureBlob) return fileRunLogStore;
  const credential = azureCredential(env, { user: 'The run log store azure-blob' });
  return azureBlobRunLogStore({ ...azureBlob, credential });
}

const RETRY_WAITS_MS = [1000, 4000];

export async function archiveRunLog(
  store: RunLogStore | undefined,
  log: { path: string; taskId: number; runId: string },
  redactor: Redactor,
  waitsMs: number[] = RETRY_WAITS_MS,
): Promise<void> {
  if (!store || store === fileRunLogStore) return;
  let error: unknown;
  for (let attempt = 0; attempt <= waitsMs.length; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, waitsMs[attempt - 1]));
    try {
      await store.upload(log.taskId, log.runId, log.path);
      rmSync(log.path, { force: true });
      removeIfEmpty(dirname(log.path));
      return;
    } catch (err) {
      error = err;
    }
  }
  new RunEventLog(log.path, log.taskId, log.runId, redactor).emit('factory', {
    type: 'log',
    level: 'warn',
    text: `Cannot upload the run log to the run log store: ${errorMessage(error)}. The next start of the factory tries again.`,
  });
}

function removeIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {}
}
