import { describe, expect, it } from 'vitest';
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
});
