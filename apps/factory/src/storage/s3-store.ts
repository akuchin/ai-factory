import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import type { ObjectStore, StoredObject } from './object-store';

export interface S3StoreOptions {
  bucket: string;
  region: string;
  prefix?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  credentials?: S3ClientConfig['credentials'];
  pageSize?: number;
  idleMs?: number;
}

export class S3ObjectStore implements ObjectStore {
  readonly type = 's3';
  private readonly client: S3Client;
  private readonly prefix: string;

  constructor(private readonly o: S3StoreOptions) {
    this.prefix = o.prefix ?? '';
    this.client = new S3Client({
      region: o.region,
      maxAttempts: 3,
      // why: socketTimeout is a limit of inactivity, thus a large upload that makes progress does not reach it.
      requestHandler: { connectionTimeout: 10_000, socketTimeout: o.idleMs ?? 60_000 },
      ...(o.forcePathStyle === undefined ? {} : { forcePathStyle: o.forcePathStyle }),
      ...(o.credentials ? { credentials: o.credentials } : {}),
      // why: some S3-compatible servers refuse the default checksums of the SDK.
      ...(o.endpoint
        ? {
            endpoint: o.endpoint,
            requestChecksumCalculation: 'WHEN_REQUIRED' as const,
            responseChecksumValidation: 'WHEN_REQUIRED' as const,
          }
        : {}),
    });
  }

  private target(key: string) {
    return { Bucket: this.o.bucket, Key: `${this.prefix}${key}` };
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ ...this.target(key), Body: body, ContentType: contentType }));
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const res = await this.client.send(new GetObjectCommand(this.target(key)));
      if (!res.Body) throw new Error('S3 gave a response with no body.');
      return await res.Body.transformToByteArray();
    } catch (err) {
      if ((err as Error).name === 'NoSuchKey') return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand(this.target(key)));
  }

  async *list(prefix: string): AsyncIterable<StoredObject> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.o.bucket,
          Prefix: `${this.prefix}${prefix}`,
          MaxKeys: this.o.pageSize,
          ContinuationToken: token,
        }),
      );
      for (const item of page.Contents ?? []) {
        if (item.Key && item.LastModified)
          yield { key: item.Key.slice(this.prefix.length), modifiedAt: item.LastModified };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}
