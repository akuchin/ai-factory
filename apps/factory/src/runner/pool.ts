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

  byName(name: string): Runner | undefined {
    return this.runners.find((r) => r.name === name);
  }

  /** Waits for a free slot. The callback runs while the run waits, for example to send a heartbeat. */
  async acquire(signal: AbortSignal, onWait: () => void, accepts: (r: Runner) => boolean = () => true): Promise<Lease> {
    if (!this.runners.some(accepts)) throw new Error('No runner in factory.yaml can run this agent.');
    for (;;) {
      const runner = this.runners
        .filter((r) => accepts(r) && (this.busy.get(r.name) ?? 0) < r.slots)
        .sort((a, b) => (this.busy.get(a.name) ?? 0) - (this.busy.get(b.name) ?? 0))[0];
      if (runner) {
        const n = (this.busy.get(runner.name) ?? 0) + 1;
        this.busy.set(runner.name, n);
        await this.store.setRunnerBusy(runner.name, n);
        let released = false;
        return {
          runner,
          release: async () => {
            if (released) return;
            released = true;
            const m = Math.max(0, (this.busy.get(runner.name) ?? 1) - 1);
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
