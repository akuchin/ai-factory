import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { LABEL_TRACKED_STATES } from '@ai-factory/shared';
import { Store } from '../src/db/store';

type Call = { who: 'pool' | 'client'; text: string; values?: unknown[] };

const CONTROL = /^\s*(begin|commit|rollback|select pg_notify)/i;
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

describe('Store transactions', () => {
  const repos = [
    { repo: 'a/a', label: 'a', auth: 'token A' },
    { repo: 'b/b', label: 'b', auth: 'token B' },
  ];

  it('syncRepositories uses one transaction on one client', async () => {
    const f = fake();
    await f.store.syncRepositories(repos);
    expect(f.texts()).toEqual(['begin', 'data', 'data', 'data', 'commit', 'select pg_notify($1, $2)']);
    expect(f.calls.slice(0, -1).every((c) => c.who === 'client')).toBe(true);
    expect(f.released()).toBe(1);
  });

  it('syncRepositories rolls back on an error', async () => {
    const f = fake({ fail: failData(2) });
    await expect(f.store.syncRepositories(repos)).rejects.toThrow('data failed');
    expect(f.texts()).toContain('rollback');
    expect(f.texts()).not.toContain('commit');
    expect(f.released()).toBe(1);
  });

  it('syncRunners notifies after the commit only', async () => {
    const f = fake();
    await f.store.syncRunners([{ name: 'r1', type: 'docker', host: 'h', slots: 1, power: null }]);
    const t = f.texts();
    expect(t.indexOf('commit')).toBeGreaterThan(-1);
    expect(t.indexOf('select pg_notify($1, $2)')).toBeGreaterThan(t.indexOf('commit'));
    expect(t.indexOf('begin')).toBe(0);

    const g = fake({ fail: failData(1) });
    await expect(g.store.syncRunners([])).rejects.toThrow('data failed');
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
    expect(f.texts()).toEqual(['begin', 'data', 'data', 'commit', 'select pg_notify($1, $2)']);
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
  const sync = (f: ReturnType<typeof fake>) => f.store.syncRepositories([{ repo: 'o/r', label: 'l', auth: 'token T' }]);

  it('T14: a rollback error does not hide the first error', async () => {
    const a = new Error('A');
    const first = failData(1);
    const f = fake({ fail: (t) => (/rollback/.test(t) ? new Error('B') : first(t) && a) });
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
    const first = failData(1);
    const f = fake({ fail: (t) => (first(t) ? a : undefined) });
    await expect(sync(f)).rejects.toBe(a);
    expect(f.releaseArgs).toEqual([a]);
    expect(f.texts()).toContain('rollback');
  });
});

describe('Store notifications', () => {
  const cases: [string, (s: Store) => Promise<unknown>, string][] = [
    ['syncRepositories', (s) => s.syncRepositories([]), 'repositories'],
    ['setRepoPoll', (s) => s.setRepoPoll('a/a', null), 'repositories'],
    ['setRunnerPower', (s) => s.setRunnerPower('r', 'ready', new Date()), 'runners'],
    ['touchRunners', (s) => s.touchRunners(['r']), 'runners'],
    ['setLabeledAt', (s) => s.setLabeledAt(1, new Date()), 'tasks'],
    ['markWorkflowStarted', (s) => s.markWorkflowStarted(1), 'tasks'],
    ['setTargetBranch', (s) => s.setTargetBranch(1, 'de-master'), 'tasks'],
    ['setRunRunner', (s) => s.setRunRunner('r', 'n'), 'tasks'],
    ['saveCheckpoint', (s) => s.saveCheckpoint(1, 'r', new Uint8Array()), 'tasks'],
    ['markCommentsSent', (s) => s.markCommentsSent([1], 'r'), 'tasks'],
    ['applyReplies', (s) => s.applyReplies('r', 1, new Map()), 'tasks'],
    ['setSpecChanges', (s) => s.setSpecChanges(1, 1), 'tasks'],
    ['setPrEnd', (s) => s.setPrEnd(1, { mergedAt: new Date(), closedAt: null }), 'tasks'],
    ['setPrConflict', (s) => s.setPrConflict(1, 'main'), 'tasks'],
    ['setStatusLabel', (s) => s.setStatusLabel(1, 'x'), 'tasks'],
    ['syncLabelPresence', (s) => s.syncLabelPresence('a/a', 'github', ['1']), 'tasks'],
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
    await f.store.syncLabelPresence('a/a', 'github', ['1']);
    await f.store.markInterrupted(1, 'code');
    expect(f.calls.some((c) => c.text.includes('pg_notify'))).toBe(false);
  });

  it('T1: syncLabelPresence updates only the label-tracked states', async () => {
    const f = fake({ rows: [], rowCount: 0 });
    await f.store.syncLabelPresence('a/a', 'github', ['1']);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.values).toEqual(['a/a', 'github', ['1'], LABEL_TRACKED_STATES]);
    expect(f.calls[0]!.text).toContain('state = any($4)');
  });

  it('T4: LABEL_TRACKED_STATES is the list of the active, stopped, and failed states', () => {
    expect([...LABEL_TRACKED_STATES]).toEqual([
      'queued',
      'spec_running',
      'spec_review',
      'coding',
      'reviewing',
      'needs_spec_change',
      'stories_running',
      'epic_blocked',
      'stopped',
      'failed',
    ]);
  });

  it('markCommentsSent with no ID sends no query', async () => {
    const f = fake();
    await f.store.markCommentsSent([], 'r');
    expect(f.calls).toEqual([]);
  });
});

describe('Store public methods', () => {
  const NAMES = [
    'notify',
    'notifyLabelsChanged',
    'close',
    'syncRepositories',
    'setRepoPoll',
    'setRepoChecks',
    'listRepositories',
    'ensureTask',
    'setLabeledAt',
    'saveTaskSettings',
    'markWorkflowStarted',
    'setTargetBranch',
    'startedTaskExists',
    'syncLabelPresence',
    'setTaskState',
    'taskRepos',
    'listLiveTasks',
    'finishedTasks',
    'countFinished',
    'countTasks',
    'getTask',
    'setTaskPipeline',
    'setTaskWithRepos',
    'getTaskExtra',
    'lastIssueBody',
    'setStatusLabel',
    'upsertStories',
    'listStories',
    'stateLog',
    'setStorySkipped',
    'removeStory',
    'setMergedSha',
    'makeEpic',
    'setBaseBranch',
    'markInterrupted',
    'markAllDetached',
    'detachRun',
    'claimDetached',
    'findReconnectRun',
    'expireDetached',
    'previousOutcomes',
    'startRun',
    'setRunRunner',
    'setRunWaitingFor',
    'finishRun',
    'listRuns',
    'getRun',
    'latestCheckpoint',
    'saveCheckpoint',
    'checkpointVersion',
    'latestSpec',
    'saveSpec',
    'listSpecVersions',
    'getSpecVersion',
    'saveAnswers',
    'getTranslations',
    'saveTranslations',
    'addProblem',
    'listProblems',
    'latestProblem',
    'resolveProblem',
    'setSpecChanges',
    'setApprovedSpec',
    'listComments',
    'addComment',
    'setCommentTranslation',
    'commentAuthor',
    'removeOpenComment',
    'resolveComment',
    'openComments',
    'markCommentsSent',
    'applyReplies',
    'setTaskBranch',
    'setTaskRepoBranch',
    'setTaskRepoPr',
    'listTaskRepos',
    'setTaskPr',
    'listFollowedPrs',
    'setPrConflict',
    'pushedSha',
    'setPushedSha',
    'startPrRound',
    'prReviewInput',
    'setPrRoundSync',
    'prRoundCiFailures',
    'prRoundInfo',
    'saveTriage',
    'listPrRounds',
    'savePrReplies',
    'unpostedPrReplies',
    'markPrReplied',
    'listPrReviews',
    'prRoundReviewers',
    'setPrEnd',
    'flowFacts',
    'syncRunners',
    'setRunnerBusy',
    'setRunnerPower',
    'touchRunners',
    'listRunners',
  ];

  it.each(NAMES)('has the method %s', (name) => {
    const store = fake().store as unknown as Record<string, unknown>;
    expect(typeof store[name], name).toBe('function');
  });

  it('has the static method connect', () => {
    expect(typeof Store.connect).toBe('function');
  });
});

describe('Store lead PR repository', () => {
  it('setTaskPr writes pr_repo and listFollowedPrs reads it', async () => {
    const w = fake();
    await w.store.setTaskPr(1, 7, 'https://github.com/o/x/pull/7', 'o/x');
    expect(w.calls[0]?.text).toContain('pr_repo = $4');
    expect(w.calls[0]?.values).toEqual([1, 7, 'https://github.com/o/x/pull/7', 'o/x']);
    const plain = fake();
    await plain.store.setTaskPr(1, 7, 'u');
    expect(plain.calls[0]?.values?.[3]).toBeNull();
    const r = fake({ rows: [{ id: 1, pr_number: 7, pr_repo: 'o/x', state: 'pr_ready', workflow_id: 'w' }] });
    expect((await r.store.listFollowedPrs('o/a'))[0]).toMatchObject({ prNumber: 7, prRepo: 'o/x' });
  });
});
