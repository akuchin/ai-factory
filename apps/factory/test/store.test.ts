import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { Store } from '../src/db/store';

type Call = { who: 'pool' | 'client'; text: string; values?: unknown[] };

const CONTROL = /^\s*(begin|commit|rollback|select pg_notify)/i;
const NOTIFY = 'select pg_notify($1, $2)';
const failData = (n: number) => {
  let seen = 0;
  return (text: string) => (!CONTROL.test(text) && ++seen === n ? new Error('data failed') : undefined);
};

function fake(opts: { rows?: unknown[]; rowCount?: number; fail?: (text: string) => Error | undefined } = {}) {
  const calls: Call[] = [];
  let released = 0;
  const releaseArgs: unknown[] = [];
  const run = (who: Call['who']) => async (text: string, values?: unknown[]) => {
    calls.push({ who, text, values });
    const err = opts.fail?.(text);
    if (err) throw err;
    return { rows: opts.rows ?? [], rowCount: opts.rowCount ?? (opts.rows ?? []).length };
  };
  const pool = {
    query: run('pool'),
    connect: async () => ({
      query: run('client'),
      release: (e?: unknown) => {
        released++;
        releaseArgs.push(e);
      },
    }),
  };
  const store = new Store(pool as unknown as pg.Pool);
  const texts = () => calls.map((c) => (CONTROL.test(c.text) ? c.text.trim() : 'data'));
  return { store, calls, texts, released: () => released, releaseArgs };
}

function expectOneTransaction(f: ReturnType<typeof fake>) {
  const texts = f.texts();
  expect(texts[0]).toBe('begin');
  expect(texts.lastIndexOf('data')).toBeLessThan(texts.indexOf('commit'));
  expect(texts.indexOf('commit')).toBeLessThan(texts.indexOf(NOTIFY));
  expect(f.calls.filter((c) => !c.text.includes(NOTIFY)).every((c) => c.who === 'client')).toBe(true);
  expect(f.released()).toBe(1);
}

describe('Store transactions', () => {
  const repos = [
    { repo: 'a/a', label: 'a', auth: 'token A' },
    { repo: 'b/b', label: 'b', auth: 'token B' },
  ];

  it('syncRepositories uses one transaction on one client', async () => {
    const f = fake();
    await f.store.repositories.syncRepositories(repos);
    expectOneTransaction(f);
  });

  it('syncRepositories rolls back on an error', async () => {
    const f = fake({ fail: failData(2) });
    const error = await f.store.repositories.syncRepositories(repos).catch((e) => e);
    expect(error.message).toBe('data failed');
    expect(f.releaseArgs).toEqual([error]);
    expect(f.texts()).toContain('rollback');
    expect(f.texts()).not.toContain('commit');
    expect(f.released()).toBe(1);
  });

  it('syncRunners notifies after the commit only', async () => {
    const f = fake();
    await f.store.runners.syncRunners([{ name: 'r1', type: 'docker', host: 'h', slots: 1, power: null }]);
    const t = f.texts();
    expect(t.indexOf('commit')).toBeGreaterThan(-1);
    expect(t.indexOf('select pg_notify($1, $2)')).toBeGreaterThan(t.indexOf('commit'));
    expect(t.indexOf('begin')).toBe(0);

    const g = fake({ fail: failData(1) });
    await expect(g.store.runners.syncRunners([])).rejects.toThrow('data failed');
    expect(g.texts()).toContain('rollback');
    expect(g.texts().some((x) => x.includes('pg_notify'))).toBe(false);
  });

  it('finishRun keeps its transaction', async () => {
    const f = fake({ rows: [{ task_id: 1 }] });
    await f.store.runs.finishRun('run', {
      state: 'succeeded',
      findings: [],
      usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      durationMs: 1,
    });
    expectOneTransaction(f);
  });
});

describe('Store comment changes', () => {
  it('removeOpenComment and resolveComment notify only when a row changed (R8)', async () => {
    for (const method of ['removeOpenComment', 'resolveComment'] as const) {
      const none = fake({ rowCount: 0 });
      expect(await none.store.comments[method](1, 2)).toBe(false);
      expect(none.calls.some((c) => c.text.includes('pg_notify'))).toBe(false);
      const one = fake({ rowCount: 1 });
      expect(await one.store.comments[method](1, 2)).toBe(true);
      expect(one.calls.some((c) => c.text.includes('pg_notify'))).toBe(true);
    }
  });
});

describe('Store.transaction failure', () => {
  const sync = (f: ReturnType<typeof fake>) =>
    f.store.repositories.syncRepositories([{ repo: 'o/r', label: 'l', auth: 'token T' }]);

  it('T14: a rollback error does not hide the first error', async () => {
    const a = new Error('A');
    const first = failData(1);
    const f = fake({ fail: (t) => (/rollback/.test(t) ? new Error('B') : first(t) && a) });
    await expect(sync(f)).rejects.toBe(a);
    expect(f.releaseArgs).toEqual([a]);
  });
});

describe('Store notifications', () => {
  const cases: [string, (s: Store) => Promise<unknown>, string][] = [
    ['syncRepositories', (s) => s.repositories.syncRepositories([]), 'repositories'],
    ['setRepoPoll', (s) => s.repositories.setRepoPoll('a/a', null), 'repositories'],
    ['setRunnerPower', (s) => s.runners.setRunnerPower('r', 'ready', new Date()), 'runners'],
    ['touchRunners', (s) => s.runners.touchRunners(['r']), 'runners'],
    ['setLabeledAt', (s) => s.tasks.setLabeledAt(1, new Date()), 'tasks'],
    ['markWorkflowStarted', (s) => s.tasks.markWorkflowStarted(1), 'tasks'],
    ['setTargetBranch', (s) => s.tasks.setTargetBranch(1, 'de-master'), 'tasks'],
    ['setRunRunner', (s) => s.runs.setRunRunner('r', 'n'), 'tasks'],
    ['saveCheckpoint', (s) => s.runs.saveCheckpoint(1, 'r', new Uint8Array()), 'tasks'],
    ['markCommentsSent', (s) => s.comments.markCommentsSent([1], 'r'), 'tasks'],
    ['applyReplies', (s) => s.comments.applyReplies('r', 1, new Map()), 'tasks'],
    ['setSpecChanges', (s) => s.spec.setSpecChanges(1, 1), 'tasks'],
    ['setPrEnd', (s) => s.prs.setPrEnd(1, { mergedAt: new Date(), closedAt: null }), 'tasks'],
    ['setPrConflict', (s) => s.prs.setPrConflict(1, 'main'), 'tasks'],
    ['setStatusLabel', (s) => s.tasks.setStatusLabel(1, 'x'), 'tasks'],
    ['syncLabelPresence', (s) => s.tasks.syncLabelPresence('a/a', 'github', ['1']), 'tasks'],
    ['markInterrupted', (s) => s.runs.markInterrupted(1, 'code'), 'tasks'],
  ];

  it.each(cases)('T5: %s sends the change message after the change', async (_name, call, type) => {
    const f = fake({ rows: [{ id: 1, version: 1, log_path: 'p' }], rowCount: 1 });
    await call(f.store);
    const last = f.calls.at(-1)!;
    expect(last.text).toContain('select pg_notify($1, $2)');
    expect(last.values).toEqual(['factory_changes', type]);
  });

  it('T6: syncLabelPresence and markInterrupted send no message when no row changed', async () => {
    const f = fake({ rows: [], rowCount: 0 });
    await f.store.tasks.syncLabelPresence('a/a', 'github', ['1']);
    await f.store.runs.markInterrupted(1, 'code');
    expect(f.calls.some((c) => c.text.includes('pg_notify'))).toBe(false);
  });

  it('markCommentsSent with no ID sends no query', async () => {
    const f = fake();
    await f.store.comments.markCommentsSent([], 'r');
    expect(f.calls).toEqual([]);
  });
});
