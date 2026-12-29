import type { ObjectStore, StorageType } from '../../src/storage/object-store';

export function memoryObjects(type: StorageType = 's3', initial: Record<string, string | Uint8Array> = {}) {
  const objects = new Map<string, Uint8Array>(Object.entries(initial).map(([key, value]) => [key, Buffer.from(value)]));
  const contentTypes = new Map<string, string>();
  const listed: string[] = [];
  const store: ObjectStore = {
    type,
    put: async (key, body, contentType) => {
      objects.set(key, Buffer.from(body));
      contentTypes.set(key, contentType);
    },
    get: async (key) => objects.get(key) ?? null,
    delete: async (key) => void objects.delete(key),
    async *list(prefix) {
      listed.push(prefix);
      for (const key of objects.keys()) if (key.startsWith(prefix)) yield { key, modifiedAt: new Date() };
    },
  };
  return { store, objects, contentTypes, listed };
}
