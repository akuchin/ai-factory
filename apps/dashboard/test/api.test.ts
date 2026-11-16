import { afterEach, describe, expect, it, vi } from 'vitest';
import { uiConfig } from '../src/api';

afterEach(() => vi.unstubAllGlobals());

describe('uiConfig', () => {
  it('sends a new request after a failure and caches a success', async () => {
    const config = { temporalUiUrl: 'u', temporalNamespace: 'n' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Server Error', json: async () => ({}) })
      .mockResolvedValue({ ok: true, json: async () => config });
    vi.stubGlobal('fetch', fetchMock);

    await expect(uiConfig()).rejects.toThrow('500');
    await expect(uiConfig()).resolves.toEqual(config);
    await expect(uiConfig()).resolves.toEqual(config);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
