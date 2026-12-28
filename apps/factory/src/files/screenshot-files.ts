import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const SCREENSHOT_FILE = /^[0-9a-f]{64}\.(png|jpg|webp)$/;

const CONTENT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

export const extensionOf = (file: string) => file.slice(file.lastIndexOf('.') + 1);

export const contentTypeOf = (file: string) => CONTENT_TYPES[extensionOf(file)] ?? 'application/octet-stream';

export const screenshotRoot = (dataDir: string) => join(dataDir, 'screenshots');

export const screenshotPath = (dataDir: string, taskId: number, file: string) =>
  join(screenshotRoot(dataDir), String(taskId), file);

export async function readScreenshot(dataDir: string, taskId: number, file: string): Promise<Uint8Array | null> {
  if (!SCREENSHOT_FILE.test(file)) return null;
  try {
    return await readFile(screenshotPath(dataDir, taskId, file));
  } catch {
    return null;
  }
}

export async function hasScreenshot(dataDir: string, taskId: number, file: string): Promise<boolean> {
  return (
    SCREENSHOT_FILE.test(file) &&
    access(screenshotPath(dataDir, taskId, file)).then(
      () => true,
      () => false,
    )
  );
}

export async function saveScreenshot(dataDir: string, taskId: number, file: string, bytes: Uint8Array) {
  const path = screenshotPath(dataDir, taskId, file);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(join(screenshotRoot(dataDir), String(taskId)), { recursive: true });
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
