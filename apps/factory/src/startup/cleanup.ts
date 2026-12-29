import type { Store } from '../db/store';
import type { Redactor } from '../events/log';
import type { RunnerPool } from '../runner/pool';
import type { Runner } from '../runner/types';
import type { RunLogArchive } from '../events/run-log-archive';
import { RunLogWriter } from '../events/run-log-writer';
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
  store: { runs: Pick<Store['runs'], 'expireDetached'>; runLogs: Store['runLogs'] };
  pool: RunnerPool;
  redactor: Redactor;
  archive?: RunLogArchive;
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
    expired.map((r) => ({ runId: r.id, taskId: r.taskId })),
    o,
  );
}

export function scheduleDetachedExpiry(
  o: {
    store: { runs: Pick<Store['runs'], 'expireDetached'>; runLogs: Store['runLogs'] };
    pool: RunnerPool;
    redactor: Redactor;
    archive?: RunLogArchive;
  },
  seconds: number,
): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    expireDetachedRuns(o).catch((err) => log('main', `Cannot expire the detached runs: ${errorMessage(err)}`));
  }, seconds * 1000);
  timer.unref();
  return timer;
}

export async function closeLogsWithNoEnd(o: { store: Pick<Store, 'runLogs'>; redactor: Redactor }): Promise<void> {
  for (const run of await o.store.runLogs.runsWithNoEnd()) {
    const position = await o.store.runLogs.position(run.runId);
    if (!position) continue;
    const writer = new RunLogWriter(o.store.runLogs, { ...run, redactor: o.redactor, seq: position.lastSeq });
    writer.emit('factory', {
      type: 'run.finished',
      outcome: run.state,
      durationMs: run.durationMs,
      usage: run.usage,
      error: run.error ?? undefined,
    });
    await writer.flush();
  }
}
