import type { Store } from '../db/store';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { endsFinished, type Redactor } from '../events/log';
import { archiveRunLog, type RunLogStore } from '../events/run-log-store';
import type { RunnerPool } from '../runner/pool';
import type { Runner } from '../runner/types';
import { closeInterruptedLogs } from '../temporal/activities';
import { errorMessage, log } from '../util';

export async function markDetachedRuns(o: {
  store: { runs: Pick<Store['runs'], 'markAllDetached'> };
  pool: RunnerPool;
}): Promise<Set<string>> {
  const detached = await o.store.runs.markAllDetached();
  if (detached.length) log('main', `Marked ${detached.length} runs as detached. A step can connect again to them.`);
  for (const r of detached) if (r.runner) o.pool.hold(r.id, r.runner);
  return new Set(detached.map((r) => r.id));
}

export async function removeOrphanWorkspaces(
  runners: Runner[],
  stoppedAtStart: (r: Runner) => boolean,
  keepRunIds: Set<string> = new Set(),
) {
  for (const r of runners.filter((x) => !stoppedAtStart(x))) {
    try {
      const orphans = await r.listOrphans(keepRunIds);
      for (const ws of orphans) await r.remove(ws);
      if (orphans.length) log('main', `Removed ${orphans.length} orphan workspaces on ${r.name}.`);
    } catch (err) {
      log('main', `Cannot remove the orphan workspaces on ${r.name}: ${errorMessage(err)}`);
    }
  }
}

export async function expireDetachedRuns(o: {
  store: { runs: Pick<Store['runs'], 'expireDetached'> };
  pool: RunnerPool;
  redactor: Redactor;
  runLogs: RunLogStore;
}): Promise<void> {
  const expired = await o.store.runs.expireDetached();
  if (!expired.length) return;
  log('main', `No step took ${expired.length} detached runs. Removing their containers.`);
  const ids = new Set(expired.map((r) => r.id));
  for (const r of expired) o.pool.unhold(r.id);
  for (const r of o.pool.runners) {
    try {
      for (const ws of (await r.listOrphans(new Set())).filter((w) => ids.has(w.runId))) await r.remove(ws);
    } catch (err) {
      log('main', `Cannot remove the containers of the detached runs on ${r.name}: ${errorMessage(err)}`);
    }
  }
  await closeInterruptedLogs(
    expired.map((r) => r.logPath),
    o.redactor,
    o.runLogs,
  );
}

export function scheduleDetachedExpiry(
  o: {
    store: { runs: Pick<Store['runs'], 'expireDetached'> };
    pool: RunnerPool;
    redactor: Redactor;
    runLogs: RunLogStore;
  },
  seconds: number,
): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    expireDetachedRuns(o).catch((err) => log('main', `Cannot expire the detached runs: ${errorMessage(err)}`));
  }, seconds * 1000);
  timer.unref();
  return timer;
}

export async function archiveFinishedLogs(o: {
  dataDir: string;
  runLogs: RunLogStore;
  redactor: Redactor;
}): Promise<void> {
  const root = join(o.dataDir, 'runs');
  if (!existsSync(root)) return;
  for (const dir of readdirSync(root)) {
    const taskId = Number(dir);
    if (!Number.isInteger(taskId)) continue;
    let files: string[];
    try {
      files = readdirSync(join(root, dir)).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const f of files) {
      const path = join(root, dir, f);
      if (endsFinished(path))
        await archiveRunLog(o.runLogs, { path, taskId, runId: f.slice(0, -'.jsonl'.length) }, o.redactor);
    }
  }
}
