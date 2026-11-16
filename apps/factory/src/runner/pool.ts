import type { Store } from '../db/store';
import type { Runner } from './types';
import { abortableSleep } from '../util';

export interface Lease {
  runner: Runner;
  release(): Promise<void>;
}

/**
 * Gives each run a free slot on a runner.
 * Stage 1 has one factory process, so the slot count stays in memory.
 */
export class RunnerPool {
  private readonly busy = new Map<string, number>();

  constructor(
    readonly runners: Runner[],
    private readonly store: Store,
  ) {
    for (const r of runners) this.busy.set(r.name, 0);
  }

  private count(name: string): number {
    return this.busy.get(name) ?? 0;
  }

  /** Waits for a free slot. The callback runs while the run waits, for example to send a heartbeat. */
  async acquire(signal: AbortSignal, onWait: () => void, accepts: (r: Runner) => boolean = () => true): Promise<Lease> {
    if (!this.runners.some(accepts)) throw new Error('No runner in factory.yaml can run this agent.');
    for (;;) {
      const runner = this.runners
        .filter((r) => accepts(r) && this.count(r.name) < r.slots)
        .sort((a, b) => this.count(a.name) - this.count(b.name))[0];
      if (runner) {
        const n = this.count(runner.name) + 1;
        this.busy.set(runner.name, n);
        try {
          await this.store.setRunnerBusy(runner.name, n);
        } catch (err) {
          // Subtract from the current value: another acquire or release can run while the store call waits.
          this.busy.set(runner.name, this.count(runner.name) - 1);
          throw err;
        }
        let released = false;
        return {
          runner,
          release: async () => {
            if (released) return;
            released = true;
            const m = Math.max(0, this.count(runner.name) - 1);
            this.busy.set(runner.name, m);
            await this.store.setRunnerBusy(runner.name, m);
          },
        };
      }
      onWait();
      await abortableSleep(1000, signal);
    }
  }
}
