import { describe, expect, it } from 'vitest';
import type { Client } from '@temporalio/client';
import type { Config } from '../src/config';
import type { Store } from '../src/db/store';
import { buildHttpApp } from '../src/http/server';
import { parseId } from '../src/http/params';

type Fake = Record<string, (...a: any[]) => unknown>;

function setup(opts: { task?: Record<string, unknown> | null; store?: Fake; delay?: number } = {}) {
  const calls: string[] = [];
  const signals: { name: string; arg: unknown }[] = [];
  const task = opts.task === undefined ? { id: 1, state: 'spec_review', workflowId: 'wf-1', repo: 'a/b', issueNumber: 3, step: null, updatedAt: 'x' } : opts.task;
  const wait = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), opts.delay ?? 0));
  const store: Fake = {
    getTask: async (id) => (calls.push(`getTask:${id}`), task),
    listTaskRepos: () => wait([]),
    listRuns: () => wait([]),
    checkpointVersion: () => wait(null),
    latestSpec: () => wait({ version: 2, content: '## Goal\n\nx\n' }),
    listSpecVersions: () => wait([]),
    listComments: () => wait([]),
    listProblems: () => wait([]),
    getTaskExtra: () => wait({ pipeline: { maxSpecChanges: 2 }, specChanges: 2 }),
    getSpecVersion: async (_id, v) => (v === 2 ? { content: '## Goal\n\nx\n' } : null),
    addComment: async (c) => ({ id: 9, ...c }),
    openComments: async () => [{}],
    removeOpenComment: async () => false,
    resolveComment: async () => false,
    ...opts.store,
  };
  const temporal = {
    workflow: { getHandle: () => ({ signal: async (name: { name: string }, arg: unknown) => void signals.push({ name: name.name, arg }) }) },
  };
  const app = buildHttpApp({
    config: { dashboardDir: '/no/such/dir', publicUrl: '', temporal: {}, repositories: [] } as unknown as Config,
    store: store as unknown as Store,
    temporal: temporal as unknown as Client,
    recheckRepositories: async () => undefined,
    changes: { subscribe: () => () => undefined },
  });
  return { app, calls, signals };
}

const post = (app: Awaited<ReturnType<typeof setup>['app']>, url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

describe('parseId', () => {
  it('accepts a positive safe integer without a leading zero (R2)', () => {
    expect(parseId('1')).toBe(1);
    expect(parseId('120')).toBe(120);
    for (const bad of ['0', '-1', '1.5', '1e3', ' 1', '01', '99999999999999999999', '', 'abc', undefined, 5]) {
      expect(parseId(bad)).toBeNull();
    }
  });
});

describe('task routes', () => {
  it('refuses a bad task ID with 400 and does not call the store (R1, R2)', async () => {
    const { app, calls } = setup();
    for (const id of ['abc', '0', '-1', '1.5', '01', '99999999999999999999']) {
      const r = await (await app).inject({ method: 'GET', url: `/api/tasks/${id}` });
      expect(r.statusCode).toBe(400);
      expect(typeof r.json().error).toBe('string');
    }
    expect(calls).toEqual([]);
  });

  it('gives 404 for an unknown task on each route (R3, R4)', async () => {
    const { app } = setup({ task: null });
    const a = await app;
    const routes: [string, string][] = [
      ['GET', ''], ['GET', '/state'], ['POST', '/stop'], ['POST', '/retry'], ['POST', '/cancel'],
      ['POST', '/comments'], ['POST', '/spec/approve'], ['POST', '/spec/request-changes'], ['POST', '/problem/resolve'],
    ];
    for (const [method, path] of routes) {
      const r = await a.inject({ method: method as 'GET', url: `/api/tasks/5${path}`, payload: method === 'POST' ? {} : undefined });
      expect(r.statusCode, path).toBe(404);
      expect(r.json()).toEqual({ error: 'Task not found.' });
    }
  });

  it('checks both IDs of the comment routes (R5)', async () => {
    const a = await setup().app;
    expect((await a.inject({ method: 'DELETE', url: '/api/tasks/1/comments/abc' })).statusCode).toBe(400);
    expect((await post(a, '/api/tasks/abc/comments/1/resolve')).statusCode).toBe(400);
    expect((await a.inject({ method: 'DELETE', url: '/api/tasks/1/comments/2' })).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/comments/2/resolve')).statusCode).toBe(409);
  });

  it('checks the body of a new comment (R6)', async () => {
    const a = await setup().app;
    for (const payload of [{ version: 'x', body: 'a' }, { version: 2 }, { version: 2, body: 5 }]) {
      expect((await post(a, '/api/tasks/1/comments', payload)).statusCode).toBe(400);
    }
    const blank = await post(a, '/api/tasks/1/comments', { version: 2, body: '  ' });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().error).toBe('Write the comment text.');
    const ok = await post(a, '/api/tasks/1/comments', { version: 2, body: ' hi ' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ taskId: 1, body: 'hi', author: 'you' });
  });

  it('checks the version to approve (R7)', async () => {
    const { app, signals } = setup();
    const a = await app;
    expect((await post(a, '/api/tasks/1/spec/approve', {})).statusCode).toBe(400);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 'abc' })).statusCode).toBe(400);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 1 })).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 2 })).statusCode).toBe(200);
    expect(signals).toEqual([{ name: 'approveSpec', arg: { version: 2 } }]);
  });

  it('checks the problem decision (R8)', async () => {
    const { app, signals } = setup({ task: { id: 1, state: 'needs_spec_change', workflowId: 'wf-1' } });
    const a = await app;
    const url = '/api/tasks/1/problem/resolve';
    const wrong = await post(a, url, { action: 'x' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('Use the action "change_spec" or "continue".');
    expect((await post(a, url, { action: 'continue', instruction: '  ' })).statusCode).toBe(400);
    expect((await post(a, url, { action: 'change_spec' })).statusCode).toBe(409);
    expect((await post(a, url, { action: 'continue', instruction: ' go on ' })).statusCode).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.arg).toEqual({ action: 'continue', instruction: 'go on' });
  });

  it('gives 409 for a wrong state before it checks the body (R9)', async () => {
    const a = await setup({ task: { id: 1, state: 'running', workflowId: 'wf-1' } }).app;
    expect((await post(a, '/api/tasks/1/spec/approve', {})).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/comments', { version: 'x' })).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/problem/resolve', { action: 'x' })).statusCode).toBe(409);
  });

  it('loads the task detail in parallel (R10)', async () => {
    const { app } = setup({ delay: 50 });
    const a = await app;
    const t0 = Date.now();
    const r = await a.inject({ method: 'GET', url: '/api/tasks/1' });
    expect(Date.now() - t0).toBeLessThan(8 * 50);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json())).toEqual(
      expect.arrayContaining(['id', 'withRepos', 'runs', 'checkpointVersion', 'spec', 'specVersions', 'comments', 'problems', 'pipeline', 'specChanges']),
    );
  });
});
