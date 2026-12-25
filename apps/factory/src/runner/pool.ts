import type { RunnerPowerState } from '@ai-factory/shared';
import type { Store } from '../db/store';
import type { PowerProvider } from './power-provider';
import type { LockToolsOptions, Runner, ToolLock } from './types';
import { abortableSleep, errorMessage, log } from '../util';

export type PoolPowerState = RunnerPowerState;

export interface PoweredRunner {
  provider: PowerProvider;
  idleMinutes: number;
  pollMs: number;
  startTimeoutMs: number;
  stopTimeoutMs: number;
  vm?: string;
}

interface PoolOptions {
  power?: Map<string, PoweredRunner>;
  onPowerChange?: (name: string, state: PoolPowerState, at: Date) => void;
  now?: () => Date;
  labels?: Map<string, string[]>;
}

export interface Lease {
  runner: Runner;
  release(): Promise<void>;
  checkPower(): Promise<string | null>;
}

interface Waiter {
  accepts: (r: Runner) => boolean;
}

interface PowerEntry extends PoweredRunner {
  state: PoolPowerState;
  bringUp: Promise<void> | null;
  stopFlow: Promise<void> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface Failure {
  error: Error;
  waiters: Set<Waiter>;
}

const TIMEOUT = Symbol('timeout');

function within<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(TIMEOUT);
    }, ms);
    run(controller.signal).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export class RunnerPool {
  private readonly busy = new Map<string, number>();
  private readonly held = new Map<string, string>();
  private readonly power = new Map<string, PowerEntry>();
  private readonly waiters = new Set<Waiter>();
  private readonly failures = new Map<string, Failure>();
  private readonly now: () => Date;
  private labels: Map<string, string[]>;

  constructor(
    readonly runners: Runner[],
    private readonly store: { runners: Pick<Store['runners'], 'setRunnerBusy'> },
    private readonly options: PoolOptions = {},
  ) {
    for (const r of runners) this.busy.set(r.name, 0);
    for (const [name, p] of options.power ?? []) {
      this.power.set(name, { ...p, state: 'stopped', bringUp: null, stopFlow: null, idleTimer: null });
    }
    this.now = options.now ?? (() => new Date());
    this.labels = new Map(options.labels);
  }

  setLabels(labels: Map<string, string[]>): void {
    this.labels = new Map(labels);
  }

  labelsOf(name: string): string[] {
    return this.labels.get(name) ?? [];
  }

  private count(name: string): number {
    return this.busy.get(name) ?? 0;
  }

  powerState(name: string): PoolPowerState {
    return this.power.get(name)?.state ?? 'ready';
  }

  initPower(name: string, state: PoolPowerState): void {
    const p = this.power.get(name);
    if (!p) return;
    this.setState(name, p, state);
    this.refreshIdle();
  }

  private setState(name: string, p: PowerEntry, state: PoolPowerState): void {
    if (p.state === state) return;
    p.state = state;
    this.options.onPowerChange?.(name, state, this.now());
  }

  hold(runId: string, runnerName: string): void {
    this.held.set(runId, runnerName);
    this.refreshIdle();
  }

  unhold(runId: string): void {
    this.held.delete(runId);
    this.refreshIdle();
  }

  private incoming(r: Runner): boolean {
    const p = this.power.get(r.name);
    return !!p && (p.bringUp !== null || p.state === 'starting');
  }

  private isReady(r: Runner): boolean {
    return this.powerState(r.name) === 'ready';
  }

  private refreshIdle(): void {
    for (const r of this.runners) {
      const p = this.power.get(r.name);
      if (!p) continue;
      const idle =
        p.state === 'ready' &&
        this.count(r.name) === 0 &&
        ![...this.held.values()].includes(r.name) &&
        ![...this.waiters].some((w) => w.accepts(r));
      if (!idle && p.idleTimer) {
        clearTimeout(p.idleTimer);
        p.idleTimer = null;
      } else if (idle && !p.idleTimer) {
        p.idleTimer = setTimeout(() => {
          p.idleTimer = null;
          p.stopFlow = this.stopVm(r.name, p).finally(() => {
            p.stopFlow = null;
          });
        }, p.idleMinutes * 60000);
      }
    }
  }

  private async stopVm(name: string, p: PowerEntry): Promise<void> {
    this.setState(name, p, 'stopping');
    try {
      await p.provider.stop();
    } catch (err) {
      log('pool', `Cannot stop the runner VM of ${name}: ${errorMessage(err)}`);
      this.setState(name, p, 'ready');
      this.refreshIdle();
      return;
    }
    const deadline = Date.now() + p.stopTimeoutMs;
    let lastState = 'not read';
    try {
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0) throw TIMEOUT;
        try {
          lastState = await within(() => p.provider.state(), left);
          if (lastState === 'stopped') break;
        } catch (err) {
          if (err === TIMEOUT) throw err;
          log('pool', `Cannot read the state of the runner VM of ${name}: ${errorMessage(err)}`);
        }
        await within((signal) => abortableSleep(p.pollMs, signal), Math.max(1, deadline - Date.now()));
      }
    } catch (err) {
      if (err !== TIMEOUT) throw err;
      log(
        'pool',
        `The runner VM of ${name} did not stop in ${Math.round((p.stopTimeoutMs / 60000) * 10) / 10} minutes (last state: ${lastState}). The next start reads the real state.`,
      );
    }
    this.setState(name, p, 'stopped');
  }

  async lockTools(image: string, tools: Record<string, string>, opts: LockToolsOptions): Promise<ToolLock[]> {
    const lease = await this.acquire(opts.signal ?? new AbortController().signal, () => undefined);
    try {
      return await lease.runner.lockTools(image, tools, opts);
    } finally {
      await lease.release();
    }
  }

  private async startVm(runner: Runner, p: PowerEntry): Promise<void> {
    const name = runner.name;
    try {
      await p.stopFlow;
      if (p.state === 'ready') return;
      this.setState(name, p, 'starting');
      const deadline = Date.now() + p.startTimeoutMs;
      const left = () => {
        const ms = deadline - Date.now();
        if (ms <= 0) throw TIMEOUT;
        return ms;
      };
      let lastState = 'not read';
      let lastDetail = 'no answer';
      let started = false;
      try {
        for (;;) {
          lastState = await within(() => p.provider.state(), left());
          if (lastState === 'stopped' && !started) {
            started = true;
            await within(() => p.provider.start(), left());
          } else if (lastState === 'running') {
            const h = await within((signal) => runner.health(signal), left());
            lastDetail = h.detail;
            if (h.ok) break;
          }
          await within((signal) => abortableSleep(p.pollMs, signal), left());
        }
      } catch (err) {
        const why =
          err === TIMEOUT
            ? `the VM was not ready in ${Math.round((p.startTimeoutMs / 60000) * 10) / 10} minutes (last state: ${lastState}, Docker: ${lastDetail})`
            : errorMessage(err);
        throw new Error(`Cannot start the runner ${name}: ${why}.`);
      }
      this.failures.delete(name);
      this.setState(name, p, 'ready');
    } catch (err) {
      const error = err as Error;
      this.failures.set(name, { error, waiters: new Set(this.waiters) });
      this.setState(name, p, 'stopped');
      log('pool', error.message);
      await p.provider.stop().catch((e) => log('pool', `Cannot stop ${name}: ${errorMessage(e)}`));
    } finally {
      p.bringUp = null;
      this.refreshIdle();
    }
  }

  async acquire(
    signal: AbortSignal,
    onWait: () => void,
    accepts: (r: Runner) => boolean = () => true,
    onNoMatch?: (noMatch: boolean) => void,
    force = false,
  ): Promise<Lease> {
    let noMatch = false;
    const waiter: Waiter = { accepts };
    this.waiters.add(waiter);
    this.refreshIdle();
    try {
      for (;;) {
        const none = !this.runners.some(accepts);
        if (none !== noMatch) {
          noMatch = none;
          onNoMatch?.(none);
        }
        if (none) {
          onWait();
          await abortableSleep(1000, signal);
          continue;
        }
        const runner = this.runners
          .filter((r) => accepts(r) && this.isReady(r) && (force || this.count(r.name) < r.slots))
          .sort((a, b) => this.count(a.name) - this.count(b.name))[0];
        if (runner) return await this.lease(runner);
        this.failIfBroken(waiter);
        this.beginBringUp(waiter);
        onWait();
        await abortableSleep(1000, signal);
      }
    } finally {
      this.waiters.delete(waiter);
      if (noMatch) onNoMatch?.(false);
      this.refreshIdle();
    }
  }

  private failIfBroken(waiter: Waiter): void {
    const usable = this.runners.some((r) => waiter.accepts(r) && (this.isReady(r) || this.incoming(r)));
    if (usable) return;
    for (const f of this.failures.values()) {
      if (!f.waiters.has(waiter)) continue;
      for (const g of this.failures.values()) g.waiters.delete(waiter);
      throw f.error;
    }
  }

  private beginBringUp(waiter: Waiter): void {
    const accepted = this.runners.filter((r) => waiter.accepts(r));
    const free = accepted.reduce((sum, r) => {
      if (this.isReady(r)) return sum + r.slots - this.count(r.name);
      return this.incoming(r) ? sum + r.slots : sum;
    }, 0);
    for (const r of accepted) {
      const p = this.power.get(r.name);
      if (!p || p.bringUp || (p.state !== 'stopped' && p.state !== 'stopping')) continue;
      const failed = this.failures.get(r.name)?.waiters;
      const waiting = [...this.waiters].filter((w) => w.accepts(r) && !failed?.has(w)).length;
      if (waiting <= free) continue;
      p.bringUp = this.startVm(r, p);
      return;
    }
  }

  private async lease(runner: Runner): Promise<Lease> {
    const n = this.count(runner.name) + 1;
    this.busy.set(runner.name, n);
    this.refreshIdle();
    try {
      await this.store.runners.setRunnerBusy(runner.name, n);
    } catch (err) {
      this.busy.set(runner.name, this.count(runner.name) - 1);
      this.refreshIdle();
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
        this.refreshIdle();
        await this.store.runners.setRunnerBusy(runner.name, m);
      },
      checkPower: async () => {
        const p = this.power.get(runner.name);
        if (!p) return null;
        let state: string;
        try {
          state = await p.provider.state();
        } catch {
          return null;
        }
        if (state === 'running' || state === 'unknown') return null;
        this.setState(runner.name, p, 'stopped');
        this.refreshIdle();
        return `The runner VM ${p.vm ?? runner.name} of ${runner.name} was evicted or stopped (state: ${state}).`;
      },
    };
  }
}
