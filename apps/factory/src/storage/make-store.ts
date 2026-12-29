import { AZURE_STORAGE_KEY_ENV, type Config } from '../config';
import type { ObjectStore } from './object-store';

export async function makeObjectStore(
  config: Pick<Config, 'storage' | 'dataDir'>,
  env: NodeJS.ProcessEnv,
): Promise<ObjectStore> {
  const { type, s3, azureBlob } = config.storage;
  if (type === 's3' && s3) {
    const { S3ObjectStore } = await import('./s3-store');
    return new S3ObjectStore(s3);
  }
  if (type === 'azure-blob' && azureBlob) {
    const { AzureBlobObjectStore } = await import('./azure-blob-store');
    const accountKey = azureBlob.endpoint ? env[AZURE_STORAGE_KEY_ENV] : undefined;
    if (accountKey) return new AzureBlobObjectStore({ ...azureBlob, login: { accountKey } });
    const { azureCredential } = await import('../azure/credential');
    const credential = azureCredential(env, { user: 'The object store azure-blob' });
    return new AzureBlobObjectStore({ ...azureBlob, login: { credential } });
  }
  const { FileObjectStore } = await import('./file-store');
  return new FileObjectStore(config.dataDir);
}
