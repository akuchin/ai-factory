import { execFileSync } from 'node:child_process';

export const AZURITE_IMAGE = 'mcr.microsoft.com/azure-storage/azurite:3.35.0';
export const SEAWEEDFS_IMAGE = 'chrislusf/seaweedfs:3.97';

export function dockerForStores(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    if (process.env.CI) throw new Error('No Docker for the object store tests.');
    return false;
  }
}
