import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeStream, type ChangeSource } from '../src/api';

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
    await expect(api.liveTasks()).rejects.toThrow('Log in first');
    expect(assign).toHaveBeenCalledWith('/api/auth/login/kc?returnTo=%2Ftasks%2F1');
  });

  it('does not read the providers for a 500', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(500, { error: 'boom' }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    await expect(api.liveTasks()).rejects.toThrow('boom');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('uiConfig', () => {
  beforeEach(() => vi.resetModules());

  it('sends a new request after a failure and caches a success', async () => {
    const config = { docsUrl: null, temporalUiUrl: 'u', temporalNamespace: 'n' };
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

describe('settings', () => {
  beforeEach(() => vi.resetModules());
  const check = { errors: [{ key: 'a', message: 'bad' }], changed: [], restart: [], missingEnv: [] };

  it('reads the settings schema', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { file: {}, repository: {} }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    expect(await api.settingsSchema()).toEqual({ file: {}, repository: {} });
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/settings/schema');
  });

  it('sends the text and the hash with PUT', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { ...check, errors: [], applied: true, hash: 'h2' }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    const out = await api.saveSettings('x: 1', 'h1');
    expect(out).toMatchObject({ kind: 'done', result: { applied: true, hash: 'h2' } });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/settings');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ text: 'x: 1', hash: 'h1' });
  });

  it('gives 422 as data and 409 as a conflict', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(422, { ...check, applied: false, hash: '' }))
      .mockResolvedValueOnce(reply(409, { error: 'changed', hash: 'new' }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    expect(await api.saveSettings('t', 'h')).toMatchObject({ kind: 'done', result: { errors: check.errors } });
    expect(await api.saveSettings('t', 'h')).toEqual({ kind: 'conflict', hash: 'new' });
  });

  it('throws the error text for 500', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(500, { error: 'disk full' })));
    const { api } = await import('../src/api');
    await expect(api.saveSettings('t', 'h')).rejects.toThrow('disk full');
  });

  it('opens the login for 401', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { pathname: '/settings', search: '', assign });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/auth/providers' ? reply(200, [{ id: 'kc', name: 'K' }]) : reply(401, {}),
      ),
    );
    const { api } = await import('../src/api');
    await expect(api.saveSettings('t', 'h')).rejects.toThrow('Log in first');
    expect(assign).toHaveBeenCalled();
  });

  it('returns the 422 body of a reload', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(422, { ...check, applied: false })));
    const { api } = await import('../src/api');
    expect(await api.reloadSettings()).toMatchObject({ kind: 'done', result: { applied: false } });
  });
});

describe('changeStream', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(types: Parameters<typeof changeStream>[0] = ['tasks']) {
    const close = vi.fn();
    const source: ChangeSource = { onmessage: null, onopen: null, onerror: null, readyState: 1, close };
    const onChange = vi.fn();
    const stream = changeStream(types, onChange, () => source);
    stream.start();
    const message = (type: string) => source.onmessage?.({ data: JSON.stringify({ type }) } as MessageEvent);
    return { source, onChange, stream, close, message };
  }

  it('loads one time on start and not on the first open', () => {
    const { source, onChange } = setup();
    expect(onChange).toHaveBeenCalledTimes(1);
    source.onopen?.({} as Event);
    vi.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('reloads one time after a reconnect', () => {
    const { source, onChange } = setup();
    source.onopen?.({} as Event);
    source.onopen?.({} as Event);
    vi.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('reloads for a listed type, one time for a window, and not for another type', () => {
    const { onChange, message } = setup();
    message('tasks');
    vi.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(2);
    message('runners');
    vi.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(2);
    message('tasks');
    message('tasks');
    vi.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('closes the stream and cancels a pending call on stop', () => {
    const { onChange, message, stream, close } = setup();
    message('tasks');
    stream.stop();
    vi.advanceTimersByTime(200);
    expect(close).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('repository editing calls', () => {
  beforeEach(() => vi.resetModules());

  async function call(run: (api: typeof import('../src/api').api) => Promise<unknown>) {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('../src/api');
    await run(api);
    const [path, init] = fetchMock.mock.calls[0] as [string, { method: string; body?: string }];
    return { path, method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
  }

  it('previews a change', async () => {
    expect(await call((a) => a.repositoryPreview({ op: 'remove', items: ['o/n'] }))).toEqual({
      path: '/api/settings/repositories/preview',
      method: 'POST',
      body: { op: 'remove', items: ['o/n'] },
    });
  });

  it('lists the installations of an App', async () => {
    expect(await call((a) => a.installations('my app'))).toMatchObject({
      path: '/api/settings/repositories/installations?app=my%20app',
      method: 'GET',
    });
  });

  it('checks an item and makes its label', async () => {
    const item = { repo: 'o/n' };
    expect(await call((a) => a.checkRepository(item))).toEqual({
      path: '/api/settings/repositories/check',
      method: 'POST',
      body: { item },
    });
    expect(await call((a) => a.createLabel(item))).toEqual({
      path: '/api/settings/repositories/label',
      method: 'POST',
      body: { item },
    });
  });

  it('exports and imports', async () => {
    expect(await call((a) => a.exportRepositories('resolved', ['o/n']))).toEqual({
      path: '/api/settings/repositories/export',
      method: 'POST',
      body: { repos: ['o/n'], mode: 'resolved' },
    });
    expect((await call((a) => a.exportRepositories('written'))).body).toEqual({ mode: 'written' });
    expect(await call((a) => a.importRepositories('x'))).toEqual({
      path: '/api/settings/repositories/import',
      method: 'POST',
      body: { text: 'x' },
    });
  });

  it('opens and reads the bootstrap PR', async () => {
    expect(await call((a) => a.bootstrap('o/n', { repo: 'o/n' }))).toEqual({
      path: '/api/repositories/o/n/bootstrap',
      method: 'POST',
      body: { item: { repo: 'o/n' } },
    });
    expect((await call((a) => a.bootstrap('o/n'))).body).toEqual({});
    expect(await call((a) => a.bootstrapPr('o/n'))).toMatchObject({
      path: '/api/repositories/o/n/bootstrap',
      method: 'GET',
    });
  });
});
