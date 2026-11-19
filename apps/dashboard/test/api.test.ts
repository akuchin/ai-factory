import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  statusText: 'S',
  json: async () => body,
});

describe('401', () => {
  beforeEach(() => vi.resetModules());

  it('opens the provider login and rejects', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { pathname: '/tasks/1', search: '', assign });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/auth/providers' ? reply(200, [{ id: 'kc', name: 'K' }]) : reply(401, {}),
      ),
    );
    const { api } = await import('../src/api');
    await expect(api.tasks()).rejects.toThrow('Log in first');
    expect(assign).toHaveBeenCalledWith('/api/auth/login/kc?returnTo=%2Ftasks%2F1');
  });

  it('does not read the providers for a 500', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(500, { error: 'boom' }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    await expect(api.tasks()).rejects.toThrow('boom');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('uiConfig', () => {
  beforeEach(() => vi.resetModules());

  it('sends a new request after a failure and caches a success', async () => {
    const config = { temporalUiUrl: 'u', temporalNamespace: 'n' };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Server Error', json: async () => ({}) })
      .mockResolvedValue({ ok: true, json: async () => config });
    vi.stubGlobal('fetch', fetchMock);

    const { uiConfig } = await import('../src/api');
    await expect(uiConfig()).rejects.toThrow('500');
    await expect(uiConfig()).resolves.toEqual(config);
    await expect(uiConfig()).resolves.toEqual(config);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('specTranslation', () => {
  beforeEach(() => vi.resetModules());

  it('reads the translation of a version', async () => {
    const dto = { version: 2, lang: 'ru', translations: { h: 'т' } };
    const fetchMock = vi.fn().mockResolvedValue(reply(200, dto));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    await expect(api.specTranslation(3, 2, 'ru')).resolves.toEqual(dto);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tasks/3/spec/2/translation?lang=ru',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});
