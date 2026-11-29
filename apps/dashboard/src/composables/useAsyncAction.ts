import { ref, watch } from 'vue';
import { errorText } from '../format';

export const SETTLE_MS = 15_000;

export interface AsyncActionOptions {
  revision?: () => unknown;
  refresh?: () => unknown;
  settleMs?: number;
}

const snapshot = (v: unknown) => JSON.stringify(v) ?? '';

export function useAsyncAction(options: AsyncActionOptions = {}) {
  const busy = ref(false);
  const pending = ref<string | null>(null);
  const error = ref<string | null>(null);

  async function load(fn: () => Promise<unknown>): Promise<boolean> {
    error.value = null;
    try {
      await fn();
      return true;
    } catch (e) {
      error.value = errorText(e);
      return false;
    }
  }

  function settle(revision: () => unknown, before: string): Promise<void> {
    if (snapshot(revision()) !== before) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(done, options.settleMs ?? SETTLE_MS);
      const stop = watch(revision, (v) => {
        if (snapshot(v) !== before) done();
      });
    });
  }

  async function run(fn: () => Promise<unknown>, name?: string): Promise<boolean> {
    busy.value = true;
    pending.value = name ?? null;
    const { revision, refresh } = options;
    const before = revision ? snapshot(revision()) : null;
    try {
      const ok = await load(fn);
      if (ok) {
        const changed = revision && before !== null ? settle(revision, before) : null;
        refresh?.();
        await changed;
      }
      return ok;
    } finally {
      busy.value = false;
      pending.value = null;
    }
  }

  const isPending = (name: string) => busy.value && pending.value === name;

  return { busy, pending, isPending, error, run, load };
}
