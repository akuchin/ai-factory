import { randomUUID } from 'node:crypto';
import type { Config } from '../config';
import type { Redactor } from '../events/log';
import { errorMessage } from '../util';
import { makeObjectStore } from './make-store';
import type { ObjectStore } from './object-store';

type MakeStore = typeof makeObjectStore;

const CHECK_PREFIX = 'startup-check/';

function placeOf({ storage, dataDir }: Pick<Config, 'storage' | 'dataDir'>): string {
  if (storage.type === 's3') return `s3, bucket ${storage.s3?.bucket}`;
  if (storage.type === 'azure-blob') return `azure-blob, container ${storage.azureBlob?.container}`;
  return `file, folder ${dataDir}`;
}

async function step<T>(operation: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const name = (err as Error).name;
    throw new Error(`${operation}: ${name && name !== 'Error' ? `${name}: ` : ''}${errorMessage(err)}`);
  }
}

async function readsNull(store: ObjectStore, key: string): Promise<void> {
  if ((await store.get(key)) !== null) throw new Error('the store gave an object that does not exist.');
}

async function writeTest(store: ObjectStore): Promise<void> {
  const key = `${CHECK_PREFIX}${randomUUID()}`;
  const body = Buffer.from(key);
  await step('write', () => store.put(key, body, 'text/plain'));
  await step('read', async () => {
    const read = await store.get(key);
    if (!read || !body.equals(read)) throw new Error('the store gave a different content.');
  });
  await step('list', async () => {
    let found = false;
    for await (const object of store.list(key)) found ||= object.key === key;
    if (!found) throw new Error('the list does not have the test object.');
  });
  await step('delete', () => store.delete(key));
  await step('read of a deleted object', () => readsNull(store, key));
}

async function readTest(store: ObjectStore): Promise<void> {
  if (store.type === 'file') return;
  await step('read of a missing object', () => readsNull(store, `${CHECK_PREFIX}${randomUUID()}`));
  await step('list', async () => {
    for await (const _ of store.list(CHECK_PREFIX)) break;
  });
}

async function checked(
  test: (store: ObjectStore) => Promise<void>,
  config: Pick<Config, 'storage' | 'dataDir'>,
  env: NodeJS.ProcessEnv,
  redactor: Redactor,
  make: MakeStore,
): Promise<ObjectStore> {
  try {
    const store = await step('make', () => make(config, env));
    await test(store);
    return store;
  } catch (err) {
    throw new Error(redactor.redact(`Object store (${placeOf(config)}): ${errorMessage(err)}`));
  }
}

export const openObjectStore = (
  config: Pick<Config, 'storage' | 'dataDir'>,
  env: NodeJS.ProcessEnv,
  redactor: Redactor,
  make: MakeStore = makeObjectStore,
) => checked(writeTest, config, env, redactor, make);

export const readObjectStore = (
  config: Pick<Config, 'storage' | 'dataDir'>,
  env: NodeJS.ProcessEnv,
  redactor: Redactor,
  make: MakeStore = makeObjectStore,
) => checked(readTest, config, env, redactor, make);
