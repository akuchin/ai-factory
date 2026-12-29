export type StorageType = 'file' | 'azure-blob' | 's3';

export interface StoredObject {
  key: string;
  modifiedAt: Date;
}

export interface ObjectStore {
  readonly type: StorageType;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): AsyncIterable<StoredObject>;
}
