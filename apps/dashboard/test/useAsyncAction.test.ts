import { nextTick, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAsyncAction } from '../src/composables/useAsyncAction';

describe('useAsyncAction', () => {
  it('run sets busy during the call and returns true on success', async () => {
    const { busy, error, run } = useAsyncAction();
    error.value = 'old';
    let during = false;
    const ok = await run(async () => {
      during = busy.value;
    });
    expect(during).toBe(true);
    expect(busy.value).toBe(false);
    expect(error.value).toBeNull();
    expect(ok).toBe(true);
  });

  it('run sets error and returns false on a throw', async () => {
    const { busy, error, run } = useAsyncAction();
    const ok = await run(async () => {
      throw new Error('boom');
    });
    expect(ok).toBe(false);
    expect(error.value).toBe('boom');
    expect(busy.value).toBe(false);
  });

  it('load does not change busy', async () => {
    const { busy, error, load } = useAsyncAction();
    let during = true;
    expect(
      await load(async () => {
        during = busy.value;
      }),
    ).toBe(true);
    expect(during).toBe(false);
    expect(
      await load(async () => {
        throw 'bad';
      }),
    ).toBe(false);
    expect(error.value).toBe('bad');
    expect(busy.value).toBe(false);
  });

  describe('with a revision', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stays busy until the revision changes, and calls refresh after the action', async () => {
      const task = ref({ state: 'spec_review' });
      const refresh = vi.fn();
      const { busy, isPending, run } = useAsyncAction({ revision: () => task.value, refresh });
      const done = run(async () => {}, 'approve');
      await Promise.resolve();
      await nextTick();
      expect(refresh).toHaveBeenCalledOnce();
      expect(busy.value).toBe(true);
      expect(isPending('approve')).toBe(true);
      expect(isPending('requestChanges')).toBe(false);

      task.value = { state: 'spec_review' };
      await nextTick();
      expect(busy.value).toBe(true);

      task.value = { state: 'coding' };
      expect(await done).toBe(true);
      expect(busy.value).toBe(false);
      expect(isPending('approve')).toBe(false);
    });

    it('stops to wait after the timeout when the revision does not change', async () => {
      vi.useFakeTimers();
      const task = ref({ state: 'spec_review' });
      const { busy, run } = useAsyncAction({ revision: () => task.value, settleMs: 1000 });
      const done = run(async () => {});
      await vi.advanceTimersByTimeAsync(999);
      expect(busy.value).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(await done).toBe(true);
      expect(busy.value).toBe(false);
    });

    it('does not wait and does not refresh after a failed action', async () => {
      const task = ref({ state: 'spec_review' });
      const refresh = vi.fn();
      const { busy, error, run } = useAsyncAction({ revision: () => task.value, refresh });
      expect(
        await run(async () => {
          throw new Error('boom');
        }),
      ).toBe(false);
      expect(refresh).not.toHaveBeenCalled();
      expect(busy.value).toBe(false);
      expect(error.value).toBe('boom');
    });

    it('does not wait when the revision changed during the request', async () => {
      const task = ref({ state: 'spec_review' });
      const { run } = useAsyncAction({ revision: () => task.value });
      expect(
        await run(async () => {
          task.value = { state: 'coding' };
        }),
      ).toBe(true);
    });
  });
});
