import type { Store } from '../db/store';
import type { Redactor } from '../events/log';
import type { Runner } from '../runner/types';
import { closeInterruptedLogs } from '../temporal/activities';
import { errorMessage, log } from '../util';

export async function markInterruptedRuns(o: { store: Store; redactor: Redactor }): Promise<void> {
  // This process runs no agent now. All "running" runs belong to a stopped process.
  const interrupted = await o.store.markAllInterrupted();
  if (interrupted.length) log('main', `Marked ${interrupted.length} runs as interrupted.`);
  closeInterruptedLogs(interrupted, o.redactor);
}

export async function removeOrphanWorkspaces(runners: Runner[], stoppedAtStart: (r: Runner) => boolean) {
  for (const r of runners.filter((x) => !stoppedAtStart(x))) {
    try {
      const orphans = await r.listOrphans(new Set());
      for (const ws of orphans) await r.remove(ws);
      if (orphans.length) log('main', `Removed ${orphans.length} orphan workspaces on ${r.name}.`);
    } catch (err) {
      log('main', `Cannot remove the orphan workspaces on ${r.name}: ${errorMessage(err)}`);
    }
  }
}
