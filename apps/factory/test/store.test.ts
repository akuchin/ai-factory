import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { Store } from '../src/db/store';

type Call = { who: 'pool' | 'client'; text: string; values?: unknown[] };

/** A fake pg.Pool. It records each query and gives the prepared rows. `fail` makes a query throw. */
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
    connect: async () => ({ query: run('client'), release: (e?: unknown) => void (released++, releaseArgs.push(e)) }),
  };
  const store = new Store(pool as unknown as pg.Pool);
  const texts = () => calls.map((c) => c.text.trim().split(/\s+/).slice(0, 3).join(' '));
  return { store, calls, texts, released: () => released, releaseArgs };
}

const created = new Date('2026-01-02T03:04:05.000Z');
const versionRow = { version: 2, content: 'x', base_sha: null, run_id: 'r', created_at: created, mermaid_errors: [] };
const problemRow = {
  id: 4,
  run_id: 'r',
  content: 'c',
  action: null,
  instruction: null,
  created_at: created,
  resolved_at: null,
};

describe('Store one-row reads', () => {
  it('getSpecVersion reads one row', async () => {
    const f = fake({ rows: [versionRow] });
    const v = await f.store.getSpecVersion(1, 2);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.text).toContain('where task_id = $1 and version = $2');
    expect(f.calls[0]!.values).toEqual([1, 2]);
    expect(v).toEqual({
      version: 2,
      content: 'x',
      baseSha: null,
      runId: 'r',
      createdAt: created.toISOString(),
      mermaidErrors: [],
    });
  });

  it('getSpecVersion gives null for no row', async () => {
    expect(await fake().store.getSpecVersion(1, 2)).toBeNull();
  });

  it('latestProblem reads one row', async () => {
    const f = fake({ rows: [problemRow] });
    const p = await f.store.latestProblem(1);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.text).toContain('order by id desc limit 1');
    expect(p).toMatchObject({ id: 4, runId: 'r', createdAt: created.toISOString(), resolvedAt: null });
    expect(await fake().store.latestProblem(1)).toBeNull();
  });
});

describe('Store.applyReplies', () => {
  it('sends one statement with two arrays', async () => {
    const f = fake();
    await f.store.applyReplies(
      'run',
      3,
      new Map([
        [5, 'ok'],
        [7, 'no'],
      ]),
    );
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0]!.values).toEqual(['run', [5, 7], ['ok', 'no'], 'The agent gave no reply to this comment.', 3]);
  });

  it('accepts an empty map', async () => {
    const f = fake();
    await f.store.applyReplies('run', 1, new Map());
    expect(f.calls[0]!.values).toEqual(['run', [], [], 'The agent gave no reply to this comment.', 1]);
  });
});

describe('Store transactions', () => {
  const repos = [
    { repo: 'a/a', label: 'a', tokenEnv: 'A' },
    { repo: 'b/b', label: 'b', tokenEnv: 'B' },
  ];

  it('syncRepositories uses one transaction on one client', async () => {
    const f = fake();
    await f.store.syncRepositories(repos);
    expect(f.texts()).toEqual([
      'begin',
      'insert into repositories',
      'insert into repositories',
      'delete from repositories',
      'commit',
      'select pg_notify($1, $2)',
    ]);
    expect(f.calls.slice(0, -1).every((c) => c.who === 'client')).toBe(true);
    expect(f.released()).toBe(1);
  });

  it('syncRepositories rolls back on an error', async () => {
    const boom = new Error('boom');
    let inserts = 0;
    const f = fake({ fail: (t) => (t.includes('insert into') && ++inserts === 2 ? boom : undefined) });
    await expect(f.store.syncRepositories(repos)).rejects.toBe(boom);
    expect(f.texts()).toContain('rollback');
    expect(f.texts()).not.toContain('commit');
    expect(f.released()).toBe(1);
  });

  it('syncRunners notifies after the commit only', async () => {
    const f = fake();
    await f.store.syncRunners([{ name: 'r1', type: 'docker', host: 'h', slots: 1 }]);
    const t = f.texts();
    expect(t.indexOf('commit')).toBeGreaterThan(-1);
    expect(t.indexOf('select pg_notify($1, $2)')).toBeGreaterThan(t.indexOf('commit'));

    const g = fake({ fail: (t) => (t.startsWith('delete') ? new Error('x') : undefined) });
    await expect(g.store.syncRunners([])).rejects.toThrow('x');
    expect(g.texts()).toContain('rollback');
    expect(g.texts().some((x) => x.includes('pg_notify'))).toBe(false);
  });

  it('finishRun keeps its transaction', async () => {
    const f = fake({ rows: [{ task_id: 1 }] });
    await f.store.finishRun('run', {
      state: 'succeeded',
      findings: [],
      usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      durationMs: 1,
    });
    expect(f.texts()).toEqual(['begin', 'update runs set', 'update tasks set', 'commit', 'select pg_notify($1, $2)']);
    expect(f.released()).toBe(1);
  });
});

describe('Store comment changes', () => {
  it('removeOpenComment and resolveComment notify only when a row changed (R8)', async () => {
    for (const method of ['removeOpenComment', 'resolveComment'] as const) {
      const none = fake({ rowCount: 0 });
      expect(await none.store[method](1, 2)).toBe(false);
      expect(none.calls.some((c) => c.text.includes('pg_notify'))).toBe(false);
      const one = fake({ rowCount: 1 });
      expect(await one.store[method](1, 2)).toBe(true);
      expect(one.calls.some((c) => c.text.includes('pg_notify'))).toBe(true);
    }
  });
});

describe('Store.transaction failure', () => {
  const sync = (f: ReturnType<typeof fake>) => f.store.syncRepositories([{ repo: 'o/r', label: 'l', tokenEnv: 'T' }]);

  it('T14: a rollback error does not hide the first error', async () => {
    const a = new Error('A');
    const f = fake({ fail: (t) => (/rollback/.test(t) ? new Error('B') : /insert|update/i.test(t) ? a : undefined) });
    await expect(sync(f)).rejects.toBe(a);
    expect(f.releaseArgs).toEqual([a]);
  });

  it('T15: a successful transaction releases with undefined', async () => {
    const f = fake();
    await sync(f);
    expect(f.releaseArgs).toEqual([undefined]);
  });

  it('T16: a query error with a good rollback is thrown and released', async () => {
    const a = new Error('A');
    const f = fake({ fail: (t) => (/insert|update/i.test(t) ? a : undefined) });
    await expect(sync(f)).rejects.toBe(a);
    expect(f.releaseArgs).toEqual([a]);
    expect(f.texts()).toContain('rollback');
  });
});

describe('Store notifications', () => {
  const cases: [string, (s: Store) => Promise<unknown>, string][] = [
    ['syncRepositories', (s) => s.syncRepositories([]), 'repositories'],
    ['setRepoPoll', (s) => s.setRepoPoll('a/a', null), 'repositories'],
    ['touchRunners', (s) => s.touchRunners(['r']), 'runners'],
    ['setLabeledAt', (s) => s.setLabeledAt(1, new Date()), 'tasks'],
    ['markWorkflowStarted', (s) => s.markWorkflowStarted(1), 'tasks'],
    ['setRunRunner', (s) => s.setRunRunner('r', 'n'), 'tasks'],
    ['saveCheckpoint', (s) => s.saveCheckpoint(1, 'r', new Uint8Array()), 'tasks'],
    ['markCommentsSent', (s) => s.markCommentsSent([1], 'r'), 'tasks'],
    ['applyReplies', (s) => s.applyReplies('r', 1, new Map()), 'tasks'],
    ['setSpecChanges', (s) => s.setSpecChanges(1, 1), 'tasks'],
    ['setPrEnd', (s) => s.setPrEnd(1, { mergedAt: new Date(), closedAt: null }), 'tasks'],
    ['setStatusLabel', (s) => s.setStatusLabel(1, 'x'), 'tasks'],
    ['syncLabelPresence', (s) => s.syncLabelPresence('a/a', [1]), 'tasks'],
    ['markInterrupted', (s) => s.markInterrupted(1, 'code'), 'tasks'],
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
    await f.store.syncLabelPresence('a/a', [1]);
    await f.store.markInterrupted(1, 'code');
    expect(f.calls.some((c) => c.text.includes('pg_notify'))).toBe(false);
  });

  it('markCommentsSent with no ID sends no query', async () => {
    const f = fake();
    await f.store.markCommentsSent([], 'r');
    expect(f.calls).toEqual([]);
  });
});
