import type { TokenCredential } from '@azure/identity';
import { BlobServiceClient, type ContainerClient, StorageSharedKeyCredential } from '@azure/storage-blob';
import { idleLimit, withIdleLimit } from './idle-limit';
import type { ObjectStore, StoredObject } from './object-store';

export interface AzureBlobStoreOptions {
  account: string;
  container: string;
  endpoint?: string;
  login: { accountKey: string } | { credential: TokenCredential };
  pageSize?: number;
  idleMs?: number;
}

const BLOCK_BYTES = 4 * 1024 * 1024;

const errorCode = (err: unknown) => {
  const e = err as { code?: string; details?: { errorCode?: string } };
  return e.details?.errorCode ?? e.code;
};

export class AzureBlobObjectStore implements ObjectStore {
  readonly type = 'azure-blob';
  private readonly container: ContainerClient;
  private readonly idleMs: number;

  constructor(private readonly o: AzureBlobStoreOptions) {
    this.idleMs = o.idleMs ?? 60_000;
    const credential =
      'accountKey' in o.login ? new StorageSharedKeyCredential(o.account, o.login.accountKey) : o.login.credential;
    this.container = new BlobServiceClient(o.endpoint ?? `https://${o.account}.blob.core.windows.net`, credential, {
      retryOptions: { maxTries: 3, retryDelayInMs: 500, maxRetryDelayInMs: 2000 },
    }).getContainerClient(o.container);
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await withIdleLimit(this.idleMs, async (limit) => {
      await this.container
        .getBlockBlobClient(key)
        .uploadData(Buffer.from(body.buffer, body.byteOffset, body.byteLength), {
          blockSize: BLOCK_BYTES,
          maxSingleShotSize: BLOCK_BYTES,
          blobHTTPHeaders: { blobContentType: contentType },
          abortSignal: limit.signal,
          onProgress: () => limit.touch(),
        });
    });
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await withIdleLimit(this.idleMs, async (limit) => {
        const res = await this.container.getBlobClient(key).download(0, undefined, { abortSignal: limit.signal });
        const stream = res.readableStreamBody as (NodeJS.ReadableStream & { destroy(e?: Error): void }) | undefined;
        if (!stream) throw new Error('Azure gave a response with no body.');
        const destroy = () => stream.destroy(limit.signal.reason);
        limit.signal.addEventListener('abort', destroy, { once: true });
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          limit.touch();
          chunks.push(chunk as Buffer);
        }
        return Buffer.concat(chunks);
      });
    } catch (err) {
      if (errorCode(err) === 'BlobNotFound') return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await withIdleLimit(this.idleMs, async (limit) => {
        await this.container.getBlobClient(key).delete({ deleteSnapshots: 'include', abortSignal: limit.signal });
      });
    } catch (err) {
      if (errorCode(err) !== 'BlobNotFound') throw err;
    }
  }

  async *list(prefix: string): AsyncIterable<StoredObject> {
    const limit = idleLimit(this.idleMs);
    const pages = this.container
      .listBlobsFlat({ prefix, abortSignal: limit.signal })
      .byPage({ maxPageSize: this.o.pageSize });
    try {
      for (;;) {
        limit.touch();
        const page = await pages.next();
        limit.stop();
        if (page.done) return;
        for (const blob of page.value.segment.blobItems)
          yield { key: blob.name, modifiedAt: blob.properties.lastModified };
      }
    } catch (err) {
      throw limit.signal.aborted ? limit.signal.reason : err;
    } finally {
      limit.stop();
    }
  }
}
