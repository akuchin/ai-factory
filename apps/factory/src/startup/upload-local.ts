import { readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { endsFinished, type Redactor } from '../events/log';
import { removeIfEmpty } from '../events/run-log-store';
import { contentTypeOf, SCREENSHOT_FILE, screenshotRoot } from '../files/screenshot-files';
import { runLogKey, screenshotKey } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage, log, withRetries } from '../util';

const AT_A_TIME = 8;
const FAILED_LIMIT = 3;

interface LocalFile {
  path: string;
  upload: () => Promise<boolean>;
}

function taskFiles(root: string): { taskId: number; path: string; name: string }[] {
  const entries = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch (err) {
      if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return [];
      throw err;
    }
  };
  return entries(root)
    .filter((dir) => /^[1-9]\d*$/.test(dir))
    .flatMap((dir) =>
      entries(join(root, dir)).map((name) => ({ taskId: Number(dir), path: join(root, dir, name), name })),
    );
}

export async function uploadLocalFiles(o: {
  dataDir: string;
  objects: ObjectStore;
  redactor: Redactor;
  waitsMs?: number[];
}): Promise<void> {
  const { objects, redactor, waitsMs } = o;
  if (objects.type === 'file') return;
  const move = async (path: string, key: string, contentType: string) => {
    await withRetries(async () => {
      await objects.put(key, await readFile(path), contentType);
    }, waitsMs);
    rmSync(path, { force: true });
    removeIfEmpty(dirname(path));
    return true;
  };
  const logs: LocalFile[] = taskFiles(join(o.dataDir, 'runs'))
    .filter((f) => f.name.endsWith('.jsonl') && endsFinished(f.path))
    .map(({ path, taskId, name }) => ({
      path,
      upload: () => move(path, runLogKey(taskId, name.slice(0, -'.jsonl'.length)), 'application/x-ndjson'),
    }));
  const screenshots: LocalFile[] = taskFiles(screenshotRoot(o.dataDir))
    .filter((f) => SCREENSHOT_FILE.test(f.name))
    .map(({ path, taskId, name }) => ({
      path,
      upload: () => move(path, screenshotKey(taskId, name), contentTypeOf(name)),
    }));
  const files = [...logs, ...screenshots];
  if (!files.length) return;
  log('main', `Uploading ${files.length} local files to the object store.`);
  let next = 0;
  let uploaded = 0;
  let failed = 0;
  const work = async () => {
    for (let file = files[next++]; file && failed < FAILED_LIMIT; file = files[next++]) {
      let reason = 'the upload failed.';
      const done = await file.upload().catch((err) => {
        reason = errorMessage(err);
        return false;
      });
      if (done) uploaded++;
      else {
        failed++;
        log('main', redactor.redact(`Cannot upload ${file.path}: ${reason}`));
      }
    }
  };
  await Promise.all(Array.from({ length: AT_A_TIME }, work));
  if (uploaded < files.length)
    log('main', `${files.length - uploaded} local files stay on the disk. The next start of the factory tries again.`);
}
