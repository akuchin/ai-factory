import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RunEvent } from '@ai-factory/shared';
import type { Store } from '../db/store';
import { parseEvents, type Redactor, runLogPath } from '../events/log';
import { removeIfEmpty } from '../events/run-log-store';
import { logLine, toChunks } from '../events/run-log-writer';
import { errorMessage, log } from '../util';

function rising(events: RunEvent[]): RunEvent[] {
  let last = 0;
  return events.filter((event) => {
    if (event.seq <= last) return false;
    last = event.seq;
    return true;
  });
}

export async function importRunLogs(o: {
  dataDir: string;
  store: Pick<Store, 'runLogs'>;
  redactor: Redactor;
}): Promise<void> {
  for (const { runId, taskId } of await o.store.runLogs.activeRuns()) {
    const path = runLogPath(o.dataDir, taskId, runId);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        log('main', `Cannot read the run log ${path}: ${errorMessage(err)}. The file stays.`);
      continue;
    }
    const events = rising(parseEvents(text.split('\n').slice(0, -1)));
    const lines = events.map((event) => logLine(event, o.redactor));
    await o.store.runLogs.importLog(runId, toChunks(runId, lines));
    rmSync(path, { force: true });
    removeIfEmpty(dirname(path));
  }
}
