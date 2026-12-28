import { errorMessage, log } from '../util';
import type { DiskPlan, Runner, RunnerDisk } from './types';

const FRESH_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const RECLAIM_PAUSE_MS = 24 * HOUR_MS;

export interface DiskLimits {
  cleanBelowPercent: number;
  stopBelowPercent: number;
  tidyHours: number;
}

export interface DiskState {
  freePercent: number | null;
  low: boolean;
}

type DiskRunner = Pick<Runner, 'name' | 'host' | 'disk'>;

interface HostDisk {
  low: boolean;
  measuredAt: number;
  tidiedAt: number;
  reclaimedAt: number;
  work: Promise<void> | null;
}

export class DiskGuard {
  private readonly hosts = new Map<string, HostDisk>();

  constructor(
    private readonly options: {
      plan: () => DiskPlan;
      limits: () => DiskLimits;
      onChange?: (host: string, state: DiskState) => void;
    },
  ) {}

  isLow(runner: DiskRunner): boolean {
    return this.hosts.get(runner.host)?.low ?? false;
  }

  tidyDue(runner: DiskRunner): boolean {
    return Date.now() - this.of(runner).tidiedAt >= this.options.limits().tidyHours * HOUR_MS;
  }

  forget(runner: DiskRunner): void {
    const state = this.hosts.get(runner.host);
    if (!state) return;
    state.measuredAt = Number.NEGATIVE_INFINITY;
    this.publish(runner.host, state, { freePercent: null, low: false });
  }

  async check(runner: DiskRunner): Promise<void> {
    const state = this.of(runner);
    if (!state.work && !state.low && Date.now() - state.measuredAt < FRESH_MS) return;
    await this.once(runner, state, false);
  }

  async cleanIdleHost(runner: DiskRunner): Promise<void> {
    await this.once(runner, this.of(runner), true);
  }

  private of(runner: DiskRunner): HostDisk {
    let state = this.hosts.get(runner.host);
    if (!state) {
      const never = Number.NEGATIVE_INFINITY;
      state = { low: false, measuredAt: never, tidiedAt: never, reclaimedAt: never, work: null };
      this.hosts.set(runner.host, state);
    }
    return state;
  }

  private once(runner: DiskRunner, state: HostDisk, idle: boolean): Promise<void> {
    if (!runner.disk) return Promise.resolve();
    state.work ??= this.keepSpace(runner, runner.disk, state, idle)
      .catch((err) => {
        log('disk', `Runner ${runner.name}: ${errorMessage(err)}`);
        this.publish(runner.host, state, { freePercent: null, low: false });
      })
      .finally(() => {
        state.measuredAt = Date.now();
        state.work = null;
      });
    return state.work;
  }

  private async keepSpace(runner: DiskRunner, disk: RunnerDisk, state: HostDisk, idle: boolean): Promise<void> {
    const plan = this.options.plan();
    const limits = this.options.limits();
    if (idle) {
      state.tidiedAt = Date.now();
      await disk.removeLeftRuns();
      await disk.tidy(plan);
    }
    let free = await disk.freePercent(plan);
    const paused = Date.now() - state.reclaimedAt < RECLAIM_PAUSE_MS;
    if (free < limits.cleanBelowPercent && (free < limits.stopBelowPercent || !paused)) {
      log('disk', `Runner ${runner.name}: ${Math.floor(free)}% of the disk is free. The factory removes caches.`);
      state.reclaimedAt = Date.now();
      if (!idle) {
        await disk.tidy(plan);
        free = await disk.freePercent(plan);
      }
      if (free < limits.cleanBelowPercent) {
        for await (const _ of disk.reclaim(plan)) {
          free = await disk.freePercent(plan);
          if (free >= limits.cleanBelowPercent) break;
        }
      }
    }
    this.publish(runner.host, state, { freePercent: free, low: free < limits.stopBelowPercent });
  }

  private publish(host: string, state: HostDisk, next: DiskState): void {
    if (next.low && !state.low)
      log('disk', `Host ${host}: only ${Math.floor(next.freePercent ?? 0)}% of the disk is free. It gets no new runs.`);
    if (!next.low && state.low) log('disk', `Host ${host} gets new runs again.`);
    state.low = next.low;
    this.options.onChange?.(host, next);
  }
}
