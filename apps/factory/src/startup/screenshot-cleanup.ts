import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { screenshotRoot } from '../files/screenshot-files';
import type { Store } from '../db/store';
import { errorMessage, log } from '../util';

const DAY_MS = 24 * 60 * 60_000;

export async function removeOldScreenshots(o: {
  dataDir: string;
  store: Pick<Store, 'screenshots'>;
  keepDays: number;
  now?: Date;
}): Promise<void> {
  const root = screenshotRoot(o.dataDir);
  const folders = await readdir(root).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  const ids = folders.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return;
  const endedBefore = new Date((o.now ?? new Date()).getTime() - o.keepDays * DAY_MS);
  for (const id of await o.store.screenshots.expiredTasks(ids, endedBefore)) {
    await rm(join(root, String(id)), { recursive: true, force: true });
  }
}

export function scheduleScreenshotCleanup(
  dataDir: string,
  store: Pick<Store, 'screenshots'>,
  keepDays: () => number,
): NodeJS.Timeout {
  const run = () =>
    void removeOldScreenshots({ dataDir, store, keepDays: keepDays() }).catch((err) =>
      log('screenshots', `Cannot remove the old screenshots: ${errorMessage(err)}`),
    );
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return timer;
}
