import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AzureBlobObjectStore } from '../src/storage/azure-blob-store';
import { FileObjectStore } from '../src/storage/file-store';
import type { ObjectStore } from '../src/storage/object-store';
import { S3ObjectStore } from '../src/storage/s3-store';
import { AZURITE_IMAGE, dockerForStores, SEAWEEDFS_IMAGE } from './helpers/object-servers';
import { branchSurvivesLossOfTheDisk } from './helpers/durable';

const docker = dockerForStores();

const keys = async (store: ObjectStore, prefix: string) => {
  const found: string[] = [];
  for await (const o of store.list(prefix)) {
    expect(Date.now() - o.modifiedAt.getTime()).toBeLessThan(5 * 60_000);
    found.push(o.key);
  }
  return found.sort();
};
const bytes = (text: string) => Buffer.from(text);
const textOf = async (store: ObjectStore, key: string) => {
  const found = await store.get(key);
  return found === null ? null : Buffer.from(found).toString();
};

function contract(name: string, make: () => { store: ObjectStore; denied: () => Promise<unknown> }) {
  const at = (path: string) => `${name}/${path}`;

  it('gives null for a missing object, and deletes it with no error', async () => {
    const { store } = make();
    expect(await store.get(at('missing'))).toBeNull();
    await store.delete(at('missing'));
  });

  it('replaces and deletes an object', async () => {
    const { store } = make();
    await store.put(at('one/file'), bytes('first'), 'text/plain');
    await store.put(at('one/file'), bytes('second'), 'text/plain');
    expect(await textOf(store, at('one/file'))).toBe('second');
    await store.delete(at('one/file'));
    expect(await textOf(store, at('one/file'))).toBeNull();
  });

  it('lists all pages of a prefix', async () => {
    const { store } = make();
    const inside = ['a/1/x', 'a/1/y', 'a/1/z/deep', 'a/1/zz', 'a/1/zzz'].map(at);
    for (const key of [...inside, at('a/12/x')]) await store.put(key, bytes('.'), 'text/plain');
    expect(await keys(store, at('a/1/'))).toEqual(inside);
    expect(await keys(store, at('a/1'))).toEqual([...inside, at('a/12/x')].sort());
    expect(await keys(store, at('none/'))).toEqual([]);
  });

  it('throws an access error, and does not give null', async () => {
    await expect(make().denied()).rejects.toThrow(/AccessDenied|Access Denied|AuthenticationFailed|EISDIR|signature/i);
  });
}

describe('the file store', () => {
  const root = mkdtempSync(join(tmpdir(), 'objects-'));
  const store = new FileObjectStore(root);
  mkdirSync(join(root, 'file', 'folder'), { recursive: true });

  contract('file', () => ({ store, denied: () => store.get('file/folder') }));

  it('does not list temporary files, and removes empty folders', async () => {
    await store.put('t/1/a', bytes('a'));
    writeFileSync(join(root, 't/1/a.0b0e3c9e-1111-4222-8333-123456789abc.tmp'), 'half');
    expect(await keys(store, 't/')).toEqual(['t/1/a']);
    await store.put('u/1/a', bytes('a'));
    await store.delete('u/1/a');
    expect(await keys(store, 'u/')).toEqual([]);
    expect(() => readFileSync(join(root, 'u'))).toThrow(/ENOENT/);
  });

  it.each(['../outside', 'a/../../outside', join(root, '..', 'outside')])('refuses the key %s', async (key) => {
    const inner = new FileObjectStore(join(root, 'inner'));
    const absolute = key.startsWith('/') ? join(root, 'outside') : key;
    writeFileSync(join(root, 'outside'), 'secret');
    const refused = /not in the object store/;
    await expect(inner.get(absolute)).rejects.toThrow(refused);
    await expect(inner.put(absolute, bytes('x'))).rejects.toThrow(refused);
    await expect(inner.delete(absolute)).rejects.toThrow(refused);
    await expect(keys(inner, absolute)).rejects.toThrow(refused);
    expect(readFileSync(join(root, 'outside'), 'utf8')).toBe('secret');
  });
});

describe('a server that does not answer', () => {
  it('gives an error to the S3 store after the time limit', async () => {
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const store = new S3ObjectStore({
      bucket: 'b',
      region: 'us-east-1',
      endpoint: `http://127.0.0.1:${port}`,
      forcePathStyle: true,
      credentials: { accessKeyId: 'a', secretAccessKey: 'b' },
      idleMs: 200,
    });
    await expect(store.get('x')).rejects.toThrow(/inactivity/);
    server.closeAllConnections();
    server.close();
  });

  it('gives an error to the Azure store after the time limit', async () => {
    const server = createServer(() => {});
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const store = new AzureBlobObjectStore({
      account: 'a',
      container: 'c',
      endpoint: `http://127.0.0.1:${port}/a`,
      login: { accountKey: Buffer.from('key').toString('base64') },
      idleMs: 200,
    });
    await expect(store.get('x')).rejects.toThrow(/nothing for 200 ms/);
    await expect(keys(store, '')).rejects.toThrow(/nothing for 200 ms/);
    server.closeAllConnections();
    server.close();
  });
});

describe.skipIf(!docker)('the Azure store with Azurite', () => {
  const account = 'devstoreaccount1';
  const accountKey = Buffer.from('factory-azurite-test-key').toString('base64');
  let endpoint = '';
  let stop = async () => {};
  const open = (key = accountKey, container = 'factory') =>
    new AzureBlobObjectStore({ account, container, endpoint, login: { accountKey: key }, pageSize: 2 });

  beforeAll(async () => {
    const { GenericContainer } = await import('testcontainers');
    const server = await new GenericContainer(AZURITE_IMAGE)
      .withEnvironment({ AZURITE_ACCOUNTS: `${account}:${accountKey}` })
      .withCommand(['azurite-blob', '--blobHost', '0.0.0.0', '--skipApiVersionCheck'])
      .withExposedPorts(10000)
      .start();
    stop = async () => void (await server.stop());
    endpoint = `http://${server.getHost()}:${server.getMappedPort(10000)}/${account}`;
    const { BlobServiceClient, StorageSharedKeyCredential } = await import('@azure/storage-blob');
    await new BlobServiceClient(endpoint, new StorageSharedKeyCredential(account, accountKey)).createContainer(
      'factory',
    );
  }, 180_000);
  afterAll(() => stop());

  contract('azure', () => ({ store: open(), denied: () => open('d3Jvbmc=').get('x') }));
  it('keeps a task branch over a loss of the disk', async () => {
    const r = await branchSurvivesLossOfTheDisk(open());
    expect(r.restored).toBe(r.expected);
    expect(r.files).toEqual(['README.md', 'a.txt', 'b.txt']);
  });

  it('throws for a missing container', async () => {
    const store = open(accountKey, 'none');
    await expect(store.get('x')).rejects.toMatchObject({ details: { errorCode: 'ContainerNotFound' } });
    await expect(store.delete('x')).rejects.toMatchObject({ details: { errorCode: 'ContainerNotFound' } });
  });
});

describe.skipIf(!docker)('the S3 store with SeaweedFS', () => {
  const credentials = { accessKeyId: 'factory', secretAccessKey: 'factory-secret' };
  let endpoint = '';
  let stop = async () => {};
  const open = (o: { bucket?: string; secretAccessKey?: string } = {}) =>
    new S3ObjectStore({
      bucket: o.bucket ?? 'factory',
      region: 'us-east-1',
      prefix: 'pre/',
      endpoint,
      forcePathStyle: true,
      credentials: { ...credentials, secretAccessKey: o.secretAccessKey ?? credentials.secretAccessKey },
      pageSize: 2,
    });

  beforeAll(async () => {
    const { GenericContainer, Wait } = await import('testcontainers');
    const identities = [
      {
        name: 'factory',
        credentials: [{ accessKey: credentials.accessKeyId, secretKey: credentials.secretAccessKey }],
        actions: ['Admin', 'Read', 'Write', 'List'],
      },
    ];
    const server = await new GenericContainer(SEAWEEDFS_IMAGE)
      .withCopyContentToContainer([{ content: JSON.stringify({ identities }), target: '/s3.json' }])
      .withCommand(['server', '-s3', '-s3.config=/s3.json', '-dir=/data'])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forLogMessage(/Start Seaweed S3 API Server/))
      .start();
    stop = async () => void (await server.stop());
    endpoint = `http://${server.getHost()}:${server.getMappedPort(8333)}`;
    const { CreateBucketCommand, S3Client } = await import('@aws-sdk/client-s3');
    const client = new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true, credentials });
    const { vi } = await import('vitest');
    await vi.waitFor(() => client.send(new CreateBucketCommand({ Bucket: 'factory' })), {
      timeout: 60_000,
      interval: 500,
    });
  }, 180_000);
  afterAll(() => stop());

  contract('s3', () => ({ store: open(), denied: () => open({ secretAccessKey: 'wrong' }).get('x') }));
  it('keeps a task branch over a loss of the disk', async () => {
    const r = await branchSurvivesLossOfTheDisk(open());
    expect(r.restored).toBe(r.expected);
    expect(r.files).toEqual(['README.md', 'a.txt', 'b.txt']);
  });

  it('throws for a missing bucket', async () => {
    const store = open({ bucket: 'none' });
    await expect(store.get('x')).rejects.toMatchObject({ name: 'NoSuchBucket' });
    await expect(store.delete('x')).rejects.toMatchObject({ name: 'NoSuchBucket' });
  });
});
