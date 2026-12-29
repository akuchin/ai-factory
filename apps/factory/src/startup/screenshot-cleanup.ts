import type { Store } from '../db/store';
import { SCREENSHOTS_PREFIX, screenshotTaskId } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage, log } from '../util';

const DAY_MS = 24 * 60 * 60_000;

export async function removeOldScreenshots(o: {
  objects: ObjectStore;
  store: Pick<Store, 'screenshots'>;
  keepDays: number;
  now?: Date;
}): Promise<void> {
  const tasks = new Map<number, string[]>();
  for await (const { key } of o.objects.list(SCREENSHOTS_PREFIX)) {
    const id = screenshotTaskId(key);
    if (id === null) continue;
    const keys = tasks.get(id) ?? [];
    keys.push(key);
    tasks.set(id, keys);
  }
  if (!tasks.size) return;
  const endedBefore = new Date((o.now ?? new Date()).getTime() - o.keepDays * DAY_MS);
  for (const id of await o.store.screenshots.expiredTasks([...tasks.keys()], endedBefore)) {
    for (const key of tasks.get(id) ?? []) await o.objects.delete(key);
  }
}

export function scheduleScreenshotCleanup(
  objects: ObjectStore,
  store: Pick<Store, 'screenshots'>,
  keepDays: () => number,
): NodeJS.Timeout {
  const run = () =>
    void removeOldScreenshots({ objects, store, keepDays: keepDays() }).catch((err) =>
      log('screenshots', `Cannot remove the old screenshots: ${errorMessage(err)}`),
    );
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return timer;
}
