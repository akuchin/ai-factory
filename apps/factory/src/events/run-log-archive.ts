import type { Store } from '../db/store';
import { runLogKey } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage, log, withRetries } from '../util';
import type { Redactor } from './log';
import { readChunks } from './run-log-store';

const PASS_EVERY_MS = 5 * 60_000;
const FAILED_LIMIT = 3;

export class RunLogArchive {
  private readonly active = new Map<string, Promise<boolean>>();

  constructor(
    private readonly store: Pick<Store, 'runLogs'>,
    private readonly objects: ObjectStore,
    private readonly redactor: Redactor,
    private readonly waitsMs?: number[],
  ) {}

  start(taskId: number, runId: string): void {
    void this.upload(taskId, runId);
  }

  upload(taskId: number, runId: string): Promise<boolean> {
    const running = this.active.get(runId);
    if (running) return running;
    const work = this.move(taskId, runId)
      .then(
        () => true,
        (err) => {
          const text = `task ${taskId}: cannot upload the log of the run ${runId}: ${errorMessage(err)}`;
          log('run-log', this.redactor.redact(text));
          return false;
        },
      )
      .finally(() => this.active.delete(runId));
    this.active.set(runId, work);
    return work;
  }

  async retryAll(): Promise<void> {
    let failed = 0;
    for (const run of await this.store.runLogs.finishedRuns()) {
      if (!(await this.upload(run.taskId, run.runId))) failed++;
      if (failed >= FAILED_LIMIT) return;
    }
  }

  schedule(): () => void {
    const pass = () =>
      this.retryAll().catch((err) => log('run-log', this.redactor.redact(`Cannot upload: ${errorMessage(err)}`)));
    void pass();
    const timer = setInterval(pass, PASS_EVERY_MS);
    timer.unref();
    return () => clearInterval(timer);
  }

  private async move(taskId: number, runId: string): Promise<void> {
    for (;;) {
      const chunks = await readChunks(this.store.runLogs, runId);
      if (!chunks) return;
      await withRetries(
        () => this.objects.put(runLogKey(taskId, runId), Buffer.from(chunks.text), 'application/x-ndjson'),
        this.waitsMs,
      );
      if (await this.store.runLogs.removeUpTo(runId, chunks.lastSeq)) return;
    }
  }
}
