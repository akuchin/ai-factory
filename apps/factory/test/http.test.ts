import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { SignalResult } from '../src/commands/workflow-signals';
import { fakeWorkflowSignals, notSent } from './helpers/workflow-signals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { type StreamMessage, type TaskState, ZERO_USAGE } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { Task } from '../src/domain/task';
import type { SettingsService } from '../src/settings/service';
import type { ChangeSource } from '../src/events/change-hub';
import { buildHttpApp } from '../src/http/server';
import { LogTail, Redactor, RunEventLog } from '../src/events/log';
import type { ObjectStore } from '../src/storage/object-store';
import { memoryObjects } from './helpers/memory-objects';
import { parseId, parseUuid } from '../src/http/params';
import {
  asStore,
  commentRow,
  fakeStore,
  type StoreFake,
  runRow,
  repositoryRow,
  runnerRow,
  specVersionRow,
  taskRow,
} from './helpers/typed-fakes';
import { SimTranslator } from '../src/translation/sim';
import type { Translator } from '../src/translation/types';
import { defaultPipeline } from './helpers/defaults';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const until = async (done: () => boolean) => {
  while (!done()) await new Promise((r) => setImmediate(r));
};

const UPDATED = new Date('2026-11-16T10:00:00.000Z');

const cache = () => {
  const m = new Map<string, string>();
  return {
    getTranslations: async (_l: string, hashes: string[]) =>
      new Map(hashes.flatMap((h) => (m.has(h) ? [[h, m.get(h)!] as [string, string]] : []))),
    saveTranslations: async (_l: string, _m: string, items: { hash: string; text: string }[]) => {
      for (const i of items) m.set(i.hash, i.text);
    },
  };
};

const defaultStore = (task: Task | null, wait: <T>(v: T) => Promise<T>, calls: string[]) =>
  fakeStore({
    tasks: {
      getTask: async (id) => {
        calls.push(`getTask:${id}`);
        return task;
      },
      getTaskExtra: () =>
        wait({
          pipeline: { ...defaultPipeline('simulated'), maxSpecChanges: 2 },
          specChanges: 2,
          withRepos: null,
          approvedSpec: null,
        }),
      taskRepos: async () => ['a/b'],
      listLiveTasks: async () => [],
      finishedTasks: async () => [],
      countFinished: async () => 0,
      countTasks: async () => 0,
    },
    prs: { listTaskRepos: () => wait([]), listPrReviews: () => wait([]), listPrRounds: () => wait([]) },
    runs: { listRuns: () => wait([]), checkpointVersion: () => wait(0), getRun: async () => null },
    spec: {
      ...cache(),
      latestSpec: () => wait({ version: 2, content: '## Goal\n\nx\n' }),
      listSpecVersions: () => wait([]),
      listProblems: () => wait([]),
      getSpecVersion: async (_id, v) => (v === 2 ? specVersionRow({ version: 2, content: '## Goal\n\nx\n' }) : null),
    },
    comments: {
      listComments: () => wait([]),
      addComment: async (c) => commentRow({ id: 9, ...c }),
      openComments: async () => [commentRow()],
      commentAuthor: async () => undefined,
      removeOpenComment: async () => false,
      resolveComment: async () => false,
    },
    stories: { stateLog: () => wait(new Map()) },
    runners: { listRunners: async () => [] },
    repositories: { listRepositories: async () => [] },
    reports: {
      flowFacts: async () => ({
        tasks: [],
        log: [],
        logSince: null,
        openPrs: 0,
        spendUsd: 0,
        codeRuns: [],
        prRounds: [],
      }),
    },
  });

const mergeFakes = (base: StoreFake, own: StoreFake = {}): StoreFake => {
  const names = Object.keys({ ...base, ...own }) as (keyof StoreFake)[];
  return Object.fromEntries(names.map((n) => [n, base[n] && own[n] ? { ...base[n], ...own[n] } : (own[n] ?? base[n])]));
};

function setup(
  opts: {
    task?: Partial<Task> | null;
    store?: StoreFake;
    changes?: ChangeSource;
    wait?: <T>(v: T) => Promise<T>;
    dashboardDir?: string;
    translator?: Translator | null;
    objects?: ObjectStore;
    signal?: () => Promise<SignalResult>;
  } = {},
) {
  const calls: string[] = [];
  const workflowSignals = fakeWorkflowSignals(opts.signal);
  const signals = workflowSignals.sent;
  const task =
    opts.task === null
      ? null
      : taskRow({ id: 1, state: 'spec_review', workflowId: 'wf-1', repo: 'a/b', issueNumber: 3, ...opts.task });
  const wait = opts.wait ?? (async <T>(v: T) => v);
  const store: StoreFake = mergeFakes(defaultStore(task, wait, calls), opts.store);
  let rechecks = 0;
  const app = buildHttpApp({
    holder: new ConfigHolder({
      dashboardDir: opts.dashboardDir ?? '/no/such/dir',
      dataDir: '/no/such/dir',
      publicUrl: 'http://factory.test',
      docsUrl: 'https://docs.test/',
      reports: { defaultFrom: '-30 days' },
      translation: { languages: ['ru'] },
      claude: {
        'claude-code': { credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN'] },
        'team-claude': { credentialEnv: [{ env: 'TEAM_CLAUDE_TOKEN', as: 'CLAUDE_CODE_OAUTH_TOKEN' }] },
      },
      copilot: {},
      opencode: { opencode: { credentialEnv: ['OPENAI_API_KEY'] } },
      temporal: { uiUrl: 'http://temporal.test', namespace: 'default' },
      runners: [
        { name: 'r1', labels: ['java'] },
        { name: 'r2', labels: [] },
      ],
      repositories: [
        {
          repo: 'a/b',
          runsOn: ['java'],
          with: [{ repo: 'a/api', path: 'api', description: null, always: false }],
          auth: { kind: 'token', tokenEnv: 'FACTORY_TEST_TOKEN_X' },
        },
        {
          repo: 'a/none',
          runsOn: [],
          translation: { languages: [] },
          auth: { kind: 'token', tokenEnv: 'FACTORY_TEST_TOKEN_X' },
        },
        {
          repo: 'a/name',
          runsOn: ['r2'],
          translation: { languages: ['ru', 'it'] },
          auth: { kind: 'token', tokenEnv: 'FACTORY_TEST_TOKEN_X' },
        },
      ],
    } as unknown as Config),
    store: asStore(store),
    signals: workflowSignals.signals,
    workflows: fakeWorkflowStarter(),
    translators: opts.translator ? { forRepo: () => opts.translator ?? null } : null,
    objects: opts.objects,
    recheckRepositories: async () => void rechecks++,
    settings: {} as SettingsService,
    changes: opts.changes ?? { subscribe: () => () => undefined },
  });
  return { app, calls, signals, rechecks: () => rechecks };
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

describe('parseUuid', () => {
  it('accepts the UUID format only (R3)', () => {
    const u = '0a1b2c3d-0000-4000-8000-00000000abcd';
    expect(parseUuid(u)).toBe(u);
    expect(parseUuid(u.toUpperCase())).toBe(u.toUpperCase());
    for (const bad of ['abc', '', 5, undefined, `${u}x`, ` ${u}`, `${u}\n`]) expect(parseUuid(bad)).toBeNull();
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
      ['GET', ''],
      ['GET', '/state'],
      ['POST', '/stop'],
      ['POST', '/retry'],
      ['POST', '/cancel'],
      ['POST', '/comments'],
      ['DELETE', '/comments/2'],
      ['POST', '/comments/2/resolve'],
      ['POST', '/spec/approve'],
      ['POST', '/spec/request-changes'],
      ['POST', '/problem/resolve'],
    ];
    for (const [method, path] of routes) {
      const r = await a.inject({
        method: method as 'GET',
        url: `/api/tasks/5${path}`,
        payload: method === 'POST' ? {} : undefined,
      });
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

  it('gives 409 for the comment routes outside the spec review and does not call the store (R6)', async () => {
    const hits: string[] = [];
    const a = await setup({
      task: { id: 1, state: 'coding', workflowId: 'wf-1' },
      store: {
        comments: {
          removeOpenComment: async () => {
            hits.push('remove');
            return true;
          },
          resolveComment: async () => {
            hits.push('resolve');
            return true;
          },
        },
      },
    }).app;
    const del = await a.inject({ method: 'DELETE', url: '/api/tasks/1/comments/2' });
    const res = await post(a, '/api/tasks/1/comments/2/resolve');
    for (const r of [del, res]) {
      expect(r.statusCode).toBe(409);
      expect(r.json()).toEqual({ error: 'Comments are possible only during the spec review.' });
    }
    expect(hits).toEqual([]);
  });

  it('refuses a text longer than 10,000 characters and keeps one of 10,000 (R9, R10)', async () => {
    const a = await setup({ task: { id: 1, state: 'needs_spec_change', workflowId: 'wf-1' } }).app;
    const long = 'x'.repeat(10_001);
    const r1 = await post(a, '/api/tasks/1/problem/resolve', { action: 'continue', instruction: long });
    expect(r1.statusCode).toBe(400);
    const r2 = await post(a, '/api/tasks/1/problem/resolve', { action: 'continue', instruction: 'x'.repeat(10_000) });
    expect(r2.statusCode).toBe(200);
    const b = await setup().app;
    expect((await post(b, '/api/tasks/1/comments', { version: 2, body: long })).statusCode).toBe(400);
    const ok = await post(b, '/api/tasks/1/comments', { version: 2, body: 'x'.repeat(10_000) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().body).toHaveLength(10_000);
  });

  it('gives 400 for bad JSON and 415 for an unsupported content type (R1)', async () => {
    const a = await setup().app;
    const bad = await a.inject({
      method: 'POST',
      url: '/api/tasks/1/comments',
      headers: { 'content-type': 'application/json' },
      payload: '{bad',
    });
    expect(bad.statusCode).toBe(400);
    expect(typeof bad.json().error).toBe('string');
    const text = await a.inject({
      method: 'POST',
      url: '/api/tasks/1/comments',
      headers: { 'content-type': 'application/xml' },
      payload: 'hi',
    });
    expect(text.statusCode).toBe(415);
  });

  it('writes the author "you" with no identity, and sends no user, in the mode none', async () => {
    const added: unknown[] = [];
    const { app, signals } = setup({
      store: {
        comments: {
          addComment: async (c) => {
            added.push(c);
            return commentRow({ id: 9, author: c.author });
          },
          commentAuthor: async () => {
            throw new Error('The mode none does not check the author.');
          },
          removeOpenComment: async () => true,
        },
      },
    });
    const a = await app;
    const r = await post(a, '/api/tasks/1/comments', { version: 2, body: 'hi' });
    expect(r.json()).toMatchObject({ author: 'you', mine: true });
    expect(added[0]).toMatchObject({ author: 'you' });
    expect(added[0]).not.toHaveProperty('authorProvider');
    expect((await a.inject({ method: 'DELETE', url: '/api/tasks/1/comments/2' })).statusCode).toBe(200);
    await post(a, '/api/tasks/1/spec/approve', { version: 2 });
    expect(signals.at(-1)?.arg).toEqual({ version: 2 });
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

  describe('comment translation', () => {
    const translate = (a: Awaited<ReturnType<typeof setup>['app']>, text: unknown, lang: unknown = 'ru') =>
      post(a, '/api/tasks/1/comments/translate', { text, lang });

    it('translates and saves nothing', async () => {
      const added: unknown[] = [];
      const a = await setup({
        translator: new SimTranslator(),
        store: {
          comments: {
            addComment: async (c) => {
              added.push(c);
              return commentRow();
            },
          },
        },
      }).app;
      const res = await translate(a, ' Привет ');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ text: '[en] Привет' });
      expect(added).toEqual([]);
    });

    it('translates from the language of the repository and gives 400 for another language', async () => {
      const seen: string[] = [];
      const spy: Translator = {
        model: 'x',
        translateBlocks: async () => [],
        translateComment: async (t, from, to) => {
          seen.push(`${from}>${to}`);
          return t;
        },
      };
      const a = await setup({ translator: spy, task: { repo: 'a/name' } }).app;
      expect((await translate(a, 'Ciao', 'it')).statusCode).toBe(200);
      expect(seen).toEqual(['it>en']);
      expect((await translate(a, 'Ciao', 'de')).statusCode).toBe(400);
      expect((await translate(a, 'Ciao', null)).statusCode).toBe(400);
      const none = await setup({ translator: spy, task: { repo: 'a/none' } }).app;
      const res = await translate(none, 'x', 'ru');
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toContain('no review languages');
      expect(seen).toHaveLength(1);
    });

    it('answers 502, 503, 409, and 400', async () => {
      const a = await setup({ translator: new SimTranslator() }).app;
      const bad = await translate(a, 'x sim:translation-fail');
      expect(bad.statusCode).toBe(502);
      expect(bad.json().error).toContain('translation');
      expect((await translate(a, '   ')).statusCode).toBe(400);
      expect((await translate(a, 5)).statusCode).toBe(400);
      expect((await translate(await setup({ translator: null }).app, 'x')).statusCode).toBe(503);
      const empty = { translateBlocks: async () => [], translateComment: async () => ' ', model: 'x' };
      expect((await translate(await setup({ translator: empty }).app, 'x')).statusCode).toBe(502);
      const other = await setup({ translator: new SimTranslator(), task: { state: 'coding' } }).app;
      expect((await translate(other, 'x')).statusCode).toBe(409);
    });

    it('saves the two texts and checks translated = false', async () => {
      const added: { body: string; bodyOriginal: string | null; translated: boolean }[] = [];
      const a = await setup({
        store: {
          comments: {
            addComment: async (c) => {
              added.push(c as never);
              return commentRow({ ...c });
            },
          },
        },
      }).app;
      const ok = await post(a, '/api/tasks/1/comments', {
        version: 2,
        body: 'Hi',
        bodyOriginal: ' Привет ',
        lang: 'ru',
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ body: 'Hi', bodyOriginal: 'Привет', translated: true });
      const noOriginal = await post(a, '/api/tasks/1/comments', { version: 2, body: 'Привет', translated: false });
      expect(noOriginal.statusCode).toBe(400);
      const ru = await post(a, '/api/tasks/1/comments', {
        version: 2,
        body: 'Привет',
        bodyOriginal: 'Привет',
        lang: 'ru',
        translated: false,
      });
      expect(ru.statusCode).toBe(200);
      expect(added.at(-1)).toMatchObject({ bodyOriginal: 'Привет', lang: 'ru', translated: false });
      const noLang = await post(a, '/api/tasks/1/comments', { version: 2, body: 'Hi', bodyOriginal: 'Привет' });
      expect(noLang.statusCode).toBe(400);
      const badLang = await post(a, '/api/tasks/1/comments', {
        version: 2,
        body: 'Hi',
        bodyOriginal: 'Ciao',
        lang: 'it',
      });
      expect(badLang.statusCode).toBe(400);
      const langOnly = await post(a, '/api/tasks/1/comments', { version: 2, body: 'Hi', lang: 'ru' });
      expect(langOnly.statusCode).toBe(400);
    });

    it('saves the language of a comment in a language of the repository', async () => {
      const added: { lang?: string | null }[] = [];
      const a = await setup({
        task: { repo: 'a/name' },
        store: {
          comments: {
            addComment: async (c) => {
              added.push(c as never);
              return commentRow({ ...c });
            },
          },
        },
      }).app;
      const ok = await post(a, '/api/tasks/1/comments', { version: 2, body: 'Hi', bodyOriginal: 'Ciao', lang: 'it' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().lang).toBe('it');
      expect(added.at(-1)?.lang).toBe('it');
    });
  });

  it('sends the repositories of an approval and refuses an unknown path', async () => {
    const { app, signals } = setup();
    const a = await app;
    const bad = await post(a, '/api/tasks/1/spec/approve', { version: 2, repos: ['db'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('The correct paths: api');
    expect(signals).toEqual([]);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 2, repos: ['api'] })).statusCode).toBe(200);
    expect(signals).toEqual([{ name: 'approveSpec', workflowId: 'wf-1', arg: { version: 2, repos: ['api'] } }]);
  });

  it('checks the version to approve (R7)', async () => {
    const { app, signals } = setup();
    const a = await app;
    expect((await post(a, '/api/tasks/1/spec/approve', {})).statusCode).toBe(400);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 'abc' })).statusCode).toBe(400);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 1 })).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/spec/approve', { version: 2 })).statusCode).toBe(200);
    expect(signals).toEqual([{ name: 'approveSpec', workflowId: 'wf-1', arg: { version: 2 } }]);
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

  it('answers a command to a task with no running workflow with 500 and the general error', async () => {
    const { app } = setup({ task: { id: 1, state: 'needs_spec_change', workflowId: 'wf-1' }, signal: notSent });
    const r = await post(await app, '/api/tasks/1/problem/resolve', { action: 'continue', instruction: 'go on' });
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: 'Internal server error.' });
  });

  it('gives 409 for a wrong state before it checks the body (R9)', async () => {
    const a = await setup({ task: { id: 1, state: 'coding', workflowId: 'wf-1' } }).app;
    expect((await post(a, '/api/tasks/1/spec/approve', {})).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/comments', { version: 'x' })).statusCode).toBe(409);
    expect((await post(a, '/api/tasks/1/problem/resolve', { action: 'x' })).statusCode).toBe(409);
  });

  it('loads the task detail in parallel (R10)', async () => {
    let reads = 0;
    let release: () => void = () => undefined;
    const released = new Promise<void>((r) => (release = r));
    const a = await setup({
      wait: async (v) => {
        reads++;
        await released;
        return v;
      },
    }).app;
    const answer = get(a, '/api/tasks/1');
    await until(() => reads > 0);
    const readsBeforeRelease = reads;
    release();
    const r = await answer;
    expect(readsBeforeRelease).toBeGreaterThan(1);
    expect(reads).toBe(readsBeforeRelease);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json())).toEqual(
      expect.arrayContaining([
        'id',
        'withRepos',
        'withSelection',
        'withChoices',
        'selectedRepos',
        'runs',
        'checkpointVersion',
        'spec',
        'specVersions',
        'comments',
        'problems',
        'pipeline',
        'specChanges',
        'attention',
      ]),
    );
  });

  it('gives attention in the task detail', async () => {
    const running = await setup({ task: { state: 'coding' } }).app;
    expect((await running.inject({ method: 'GET', url: '/api/tasks/1' })).json().attention).toBeNull();
    const failed = await setup({ task: { state: 'failed', error: 'boom' } }).app;
    expect((await failed.inject({ method: 'GET', url: '/api/tasks/1' })).json().attention).toEqual({
      reason: 'failed',
      details: ['boom'],
    });
  });
});

const taskIn = (state: TaskState): Partial<Task> => ({
  id: 1,
  state,
  workflowId: 'wf-1',
  repo: 'a/b',
  issueNumber: 3,
  step: 'code',
  updatedAt: UPDATED,
});
const get = (app: Awaited<ReturnType<typeof setup>['app']>, url: string) => app.inject({ method: 'GET', url });

describe('routes with a correct request', () => {
  it('R13: /api/runners returns the power object unchanged', async () => {
    const power = { state: 'ready' as const, lastStartedAt: '2026-01-01T00:00:00.000Z', lastStoppedAt: null };
    const { app } = setup({ store: { runners: { listRunners: async () => [runnerRow({ name: 'r1', power })] } } });
    expect((await get(await app, '/api/runners')).json()).toMatchObject([{ power }]);
  });

  it('/api/agents gives the names and the types, and no variable names', async () => {
    const { app } = setup();
    const res = await get(await app, '/api/agents');
    expect(res.json()).toEqual([
      { name: 'simulated', type: 'simulated' },
      { name: 'claude-code', type: 'claude-code' },
      { name: 'team-claude', type: 'claude-code' },
      { name: 'opencode', type: 'opencode' },
    ]);
    expect(res.body).not.toMatch(/TOKEN|API_KEY/);
  });

  it('R13: /api/health, /api/config, and the lists answer 200', async () => {
    const { app, rechecks } = setup({
      store: {
        tasks: { listLiveTasks: async () => [taskRow({ id: 1 })] },
        runners: { listRunners: async () => [runnerRow({ name: 'r1' })] },
        repositories: { listRepositories: async () => [repositoryRow({ repo: 'a/b' })] },
      },
    });
    const a = await app;
    expect((await get(a, '/api/health')).json()).toEqual({ ok: true });
    expect((await get(a, '/api/config')).json()).toEqual({
      publicUrl: 'http://factory.test',
      docsUrl: 'https://docs.test/',
      temporalUiUrl: 'http://temporal.test',
      temporalNamespace: 'default',
    });
    expect((await get(a, '/api/tasks/live')).json()).toMatchObject([{ id: 1 }]);
    expect((await get(a, '/api/runners')).json()).toMatchObject([{ name: 'r1', power: null }]);
    expect((await get(a, '/api/repositories')).json()).toMatchObject([{ repo: 'a/b' }]);
    const re = await post(a, '/api/repositories/recheck');
    expect(re.statusCode).toBe(200);
    expect(re.json()).toEqual({ ok: true });
    expect(rechecks()).toBe(1);
  });

  it('R13: /api/tasks/finished gives a page and the counts with the filters of the query', async () => {
    const pages: unknown[] = [];
    const counts: unknown[] = [];
    const { app } = setup({
      store: {
        tasks: {
          finishedTasks: async (f, page) => {
            pages.push({ ...f, ...page });
            return [taskRow({ id: 5, state: 'merged' })];
          },
          countFinished: async (f) => {
            counts.push(f.states);
            return f.states.includes('merged') ? 7 : 2;
          },
          countTasks: async () => 12,
        },
      },
    });
    const a = await app;
    const r = await get(a, '/api/tasks/finished?group=done&repo=a/b&q=cart&offset=25&limit=25');
    expect(r.json()).toMatchObject({ tasks: [{ id: 5 }], done: 7, cancelled: 2, total: 12 });
    expect(pages).toEqual([
      { repos: ['a/b'], repo: 'a/b', text: 'cart', states: ['pr_ready', 'pr_closed', 'merged'], offset: 25, limit: 25 },
    ]);
    expect(counts).toEqual([['pr_ready', 'pr_closed', 'merged'], ['cancelled']]);
    for (const bad of ['limit=101', 'limit=-1', 'group=active&limit=1', 'offset=x&limit=1', '']) {
      expect((await get(a, `/api/tasks/finished?${bad}`)).statusCode).toBe(400);
    }
  });

  it('R4: /api/tasks/live returns storyPlan for a story and null for a task and an epic', async () => {
    const plan = { key: 'a', title: 't', body: '', acceptance: [], dependsOn: ['b'], areas: ['x.ts'] };
    const { app } = setup({
      store: {
        tasks: {
          listLiveTasks: async () => [
            taskRow({ id: 1 }),
            taskRow({ id: 2, kind: 'epic' }),
            taskRow({ id: 3, kind: 'story', epicId: 2, storyKey: 'a', story: plan, storySkipped: true }),
          ],
        },
      },
    });
    const list = (await get(await app, '/api/tasks/live')).json();
    expect(list.map((t: { storyPlan: unknown }) => t.storyPlan)).toEqual([
      null,
      null,
      { dependsOn: ['b'], areas: ['x.ts'], skipped: true },
    ]);
    expect(list[2]).not.toHaveProperty('story');
    expect(list[2]).not.toHaveProperty('storySkipped');
  });

  it('R13: /api/tasks/:id/state gives the state and its label', async () => {
    const r = await get(await setup({ task: taskIn('coding') }).app, '/api/tasks/1/state');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      id: 1,
      repo: 'a/b',
      issueNumber: 3,
      state: 'coding',
      step: 'code',
      label: expect.any(String),
    });
  });

  it('T3: the task detail sends ISO strings and null for empty dates', async () => {
    const r = await get(
      await setup({ task: { ...taskIn('coding'), createdAt: UPDATED, labeledAt: null } }).app,
      '/api/tasks/1',
    );
    expect(r.json()).toMatchObject({
      createdAt: '2026-11-16T10:00:00.000Z',
      updatedAt: '2026-11-16T10:00:00.000Z',
      labeledAt: null,
    });
    const s = await get(await setup({ task: taskIn('coding') }).app, '/api/tasks/1/state');
    expect(s.json().updatedAt).toBe('2026-11-16T10:00:00.000Z');
  });

  it('R13: the DTOs have the labels and the matching runners from the configuration', async () => {
    const store = {
      runners: { listRunners: async () => [runnerRow({ name: 'r1' }), runnerRow({ name: 'r2' })] },
      repositories: {
        listRepositories: async () => ['a/b', 'a/none', 'a/name'].map((repo) => repositoryRow({ repo })),
      },
    };
    const a = await setup({ store }).app;
    expect((await get(a, '/api/runners')).json()).toMatchObject([
      { name: 'r1', labels: ['java'] },
      { name: 'r2', labels: [] },
    ]);
    expect((await get(a, '/api/repositories')).json()).toMatchObject([
      { repo: 'a/b', runsOn: ['java'], runners: ['r1'] },
      { repo: 'a/none', runsOn: [], runners: [] },
      { repo: 'a/name', runsOn: ['r2'], runners: ['r2'] },
    ]);
  });

  it('T4: authPresent comes from the environment', async () => {
    const store = {
      repositories: {
        listRepositories: async () => [repositoryRow({ repo: 'a/b', auth: 'token FACTORY_TEST_TOKEN_X' })],
      },
    };
    const a = await setup({ store }).app;
    process.env.FACTORY_TEST_TOKEN_X = 'v';
    try {
      expect((await get(a, '/api/repositories')).json()[0].authPresent).toBe(true);
    } finally {
      delete process.env.FACTORY_TEST_TOKEN_X;
    }
    expect((await get(a, '/api/repositories')).json()[0].authPresent).toBe(false);
  });

  it('R13: /api/reports/flow gives a report, for all repositories and for one', async () => {
    const a = await setup().app;
    const all = await get(a, '/api/reports/flow');
    expect(all.statusCode).toBe(200);
    expect(all.json()).toMatchObject({ repo: null, fromText: '-30 days' });
    expect((await get(a, '/api/reports/flow?repo=a/b&from=-7 days')).json()).toMatchObject({
      repo: 'a/b',
      fromText: '-7 days',
    });
  });

  it('R13: the comment routes and the spec routes answer 200 with the right state', async () => {
    const { app, signals } = setup({
      task: taskIn('spec_review'),
      store: { comments: { removeOpenComment: async () => true, resolveComment: async () => true } },
    });
    const a = await app;
    expect((await a.inject({ method: 'DELETE', url: '/api/tasks/1/comments/2' })).json()).toEqual({ ok: true });
    expect((await post(a, '/api/tasks/1/comments/2/resolve')).json()).toEqual({ ok: true });
    expect((await post(a, '/api/tasks/1/spec/request-changes')).json()).toEqual({ ok: true });
    expect(signals.map((s) => s.name)).toEqual(['requestChanges']);
  });
});

describe('stop, retry, and cancel', () => {
  const cases: { route: string; ok: TaskState; bad: TaskState; signal: string }[] = [
    { route: 'stop', ok: 'coding', bad: 'failed', signal: 'stop' },
    { route: 'retry', ok: 'failed', bad: 'coding', signal: 'retry' },
    { route: 'cancel', ok: 'pr_ready', bad: 'merged', signal: 'cancel' },
  ];
  for (const c of cases) {
    it(`R15: ${c.route} sends the signal one time in the state "${c.ok}"`, async () => {
      const { app, signals } = setup({ task: taskIn(c.ok) });
      const r = await post(await app, `/api/tasks/1/${c.route}`);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true });
      expect(signals.map((s) => s.name)).toEqual([c.signal]);
    });

    it(`R14, R15: ${c.route} gives 409 in the state "${c.bad}" and sends no signal`, async () => {
      const { app, signals } = setup({ task: taskIn(c.bad) });
      const r = await post(await app, `/api/tasks/1/${c.route}`);
      expect(r.statusCode).toBe(409);
      expect(typeof r.json().error).toBe('string');
      expect(signals).toEqual([]);
    });
  }
});

describe('resolve conflicts', () => {
  it('R13: sends the signal of a person for a marked PR in pr_ready, and gives 409 without the mark', async () => {
    const marked = setup({ task: { ...taskIn('pr_ready'), prConflictBase: 'main' } });
    const r = await post(await marked.app, '/api/tasks/1/resolve-conflicts');
    expect(r.statusCode).toBe(200);
    expect(marked.signals).toEqual([{ name: 'resolveConflict', workflowId: 'wf-1', arg: { source: 'person' } }]);

    const clean = setup({ task: { ...taskIn('pr_ready'), prConflictBase: null } });
    const bad = await post(await clean.app, '/api/tasks/1/resolve-conflicts');
    expect(bad.statusCode).toBe(409);
    expect(typeof bad.json().error).toBe('string');
    expect(clean.signals).toEqual([]);
  });
});

describe('error answers', () => {
  it('R14: /api/runs/:runId/events gives 404 for an unknown run', async () => {
    const r = await get(await setup().app, '/api/runs/00000000-0000-0000-0000-000000000000/events');
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'Run not found.' });
  });

  it('R4: /api/runs/:runId/events gives 400 for a bad run ID and does not call getRun', async () => {
    let called = false;
    const a = await setup({
      store: {
        runs: {
          getRun: async () => {
            called = true;
            return null;
          },
        },
      },
    }).app;
    const r = await get(a, '/api/runs/abc/events');
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'The run ID must be a UUID.' });
    expect(called).toBe(false);
  });

  it('R14: /api/reports/flow gives 400 for an unknown repository and for a bad period', async () => {
    const a = await setup().app;
    for (const url of [
      '/api/reports/flow?repo=x/y',
      '/api/reports/flow?from=abc',
      '/api/reports/flow?from=2026-11-10&to=2026-11-01',
    ]) {
      const r = await get(a, url);
      expect(r.statusCode, url).toBe(400);
      expect(typeof r.json().error).toBe('string');
    }
  });

  it('R16: a store method that throws gives 500 with a fixed message (R2)', async () => {
    const a = await setup({
      store: {
        tasks: {
          listLiveTasks: async () => {
            throw new Error('db is down');
          },
        },
      },
    }).app;
    const r = await get(a, '/api/tasks/live');
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: 'Internal server error.' });
    expect(r.body).not.toContain('db is down');
  });

  it('R17: an unknown path under /api/ gives 404 JSON when the dashboard folder exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dashboard-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<html>app</html>');
      const a = await setup({ dashboardDir: dir }).app;
      const r = await get(a, '/api/nothing');
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'Not found.' });
      expect((await get(a, '/tasks/1')).body).toContain('app');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('live log stream and a closed client', () => {
  const RUN = '00000000-0000-0000-0000-000000000001';

  beforeEach(() => void vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function open(read: () => Promise<[]>) {
    const spy = vi.spyOn(LogTail.prototype, 'read').mockImplementation(read);
    const a = await setup({
      store: { runs: { getRun: async () => ({ ...runRow({ id: RUN }), logPath: '/no/such/log.jsonl' }) } },
    }).app;
    let left = false;
    a.server.on('request', (r) => r.on('close', () => (left = true)));
    await a.listen({ port: 0, host: '127.0.0.1' });
    const port = (a.server.address() as { port: number }).port;
    const req = request({ host: '127.0.0.1', port, path: `/api/runs/${RUN}/events` });
    req.on('error', () => undefined);
    req.end();
    const leave = async () => {
      req.destroy();
      await until(() => left);
    };
    return { spy, a, leave };
  }

  it('starts no timer when the client left during the first read', async () => {
    let release: () => void = () => undefined;
    const { spy, a, leave } = await open(() => new Promise<[]>((r) => (release = () => r([]))));
    try {
      await until(() => spy.mock.calls.length === 1);
      await leave();
      release();
      await a.inject({ url: '/api/health' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await a.close();
    }
  });

  it('stops the timer after the client left', async () => {
    const { spy, a, leave } = await open(async () => []);
    try {
      await until(() => vi.getTimerCount() === 1);
      const before = spy.mock.calls.length;
      vi.advanceTimersToNextTimer();
      expect(spy.mock.calls.length).toBe(before + 1);
      await leave();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await a.close();
    }
  });
});

describe('run log stream with a real log file', () => {
  const RUN = '00000000-0000-0000-0000-000000000002';
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let dir = '';
  const open = async () => {
    dir = mkdtempSync(join(tmpdir(), 'run-stream-'));
    const path = join(dir, 'run.jsonl');
    const log = new RunEventLog(path, 1, RUN, new Redactor([]));
    const app = await setup({ store: { runs: { getRun: async () => ({ ...runRow({ id: RUN }), logPath: path }) } } })
      .app;
    return { app, log };
  };
  const finish = (log: RunEventLog) =>
    log.emit('agent', { type: 'run.finished', outcome: 'succeeded', durationMs: 1, usage: ZERO_USAGE });
  const addTwo = (log: RunEventLog) => {
    log.emit('agent', { type: 'log', level: 'info', text: 'one' });
    log.emit('agent', { type: 'log', level: 'info', text: 'two' });
  };
  const ids = (body: string) => [...body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('R8: sends each event with its seq, then the end event', async () => {
    const { app, log } = await open();
    addTwo(log);
    finish(log);
    const r = await app.inject({ method: 'GET', url: `/api/runs/${RUN}/events` });
    expect(r.statusCode).toBe(200);
    expect(ids(r.body)).toEqual([1, 2, 3]);
    expect(r.body.indexOf('"text":"one"')).toBeLessThan(r.body.indexOf('"text":"two"'));
    expect(r.body.trimEnd().endsWith('event: end\ndata: {}')).toBe(true);
  });

  it('R9: Last-Event-ID and ?after= skip the events that the client has, and the header wins', async () => {
    const { app, log } = await open();
    addTwo(log);
    finish(log);
    const url = `/api/runs/${RUN}/events`;
    const header = await app.inject({ method: 'GET', url, headers: { 'last-event-id': '2' } });
    expect(ids(header.body)).toEqual([3]);
    const query = await app.inject({ method: 'GET', url: `${url}?after=1` });
    expect(ids(query.body)).toEqual([2, 3]);
    const both = await app.inject({ method: 'GET', url: `${url}?after=1`, headers: { 'last-event-id': '2' } });
    expect(ids(both.body)).toEqual([3]);
  });

  it('R10: sends an event that is added after the connect, then ends after run.finished', async () => {
    const { app, log } = await open();
    log.emit('agent', { type: 'log', level: 'info', text: 'before' });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    let text = '';
    let ended = false;
    const req = request({ host: '127.0.0.1', port, path: `/api/runs/${RUN}/events` }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => (ended = true));
    });
    req.on('error', () => undefined);
    req.end();
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await sleep(50);
      expect(done()).toBe(true);
    };
    try {
      await until(() => text.includes('"text":"before"'));
      expect(text).not.toContain('"text":"after"');
      log.emit('agent', { type: 'log', level: 'info', text: 'after' });
      await until(() => text.includes('"text":"after"'));
      expect(ended).toBe(false);
      finish(log);
      await until(() => ended);
      expect(ids(text)).toEqual([1, 2, 3]);
      expect(text).toContain('event: end');
    } finally {
      req.destroy();
      await app.close();
    }
  });
});

describe('run log stream from the run log store', () => {
  const RUN = '00000000-0000-0000-0000-000000000003';
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const ids = (body: string) => [...body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      JSON.stringify(
        i === n - 1
          ? { seq: i + 1, type: 'run.finished', outcome: 'succeeded' }
          : { seq: i + 1, type: 'log', level: 'info', text: 'x' },
      ),
    ).join('\n');
  const appWith = async (path: string, read: () => Promise<string | null>) =>
    setup({
      store: { runs: { getRun: async () => ({ ...runRow({ id: RUN }), logPath: path }) } },
      objects: {
        ...memoryObjects().store,
        get: async () => {
          const text = await read();
          return text === null ? null : Buffer.from(text);
        },
      },
    }).app;

  it('R13: reads the events after "after" from the store when there is no local file', async () => {
    const a = await appWith('/no/such/log.jsonl', async () => lines(4));
    const r = await a.inject({ method: 'GET', url: `/api/runs/${RUN}/events?after=1` });
    expect(ids(r.body)).toEqual([2, 3, 4]);
    expect(r.body.trimEnd().endsWith('event: end\ndata: {}')).toBe(true);
  });

  it.each([
    ['no log in the store', null, []],
    ['a stored log with no run.finished', lines(2).split('\n')[0] as string, [1]],
  ])('waits for the log file when there is no file and %s', async (_name, stored, before) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const dir = mkdtempSync(join(tmpdir(), 'run-stream-wait-'));
    const path = join(dir, 'run.jsonl');
    const a = await appWith(path, async () => stored);
    await a.listen({ port: 0, host: '127.0.0.1' });
    const port = (a.server.address() as { port: number }).port;
    let text = '';
    const req = request({ host: '127.0.0.1', port, path: `/api/runs/${RUN}/events` }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
    });
    req.on('error', () => undefined);
    req.end();
    try {
      await until(() => vi.getTimerCount() === 1 && text.includes('retry:'));
      expect(ids(text)).toEqual(before);
      const log = new RunEventLog(path, 1, RUN, new Redactor([]));
      if (before.length) log.emit('agent', { type: 'log', level: 'info', text: 'x' });
      log.emit('agent', { type: 'log', level: 'info', text: 'late' });
      await until(() => {
        vi.advanceTimersToNextTimer();
        return text.includes('late');
      });
      expect(ids(text)).toEqual(before.length ? [1, 2] : [1]);
      expect(text).not.toContain('event: end');
    } finally {
      req.destroy();
      await a.close();
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('R14: reads the rest from the store when the file is deleted during the stream', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-stream-store-'));
    const path = join(dir, 'run.jsonl');
    const log = new RunEventLog(path, 1, RUN, new Redactor([]));
    log.emit('agent', { type: 'log', level: 'info', text: 'x' });
    log.emit('agent', { type: 'log', level: 'info', text: 'x' });
    const a = await appWith(path, async () => lines(4));
    await a.listen({ port: 0, host: '127.0.0.1' });
    const port = (a.server.address() as { port: number }).port;
    let text = '';
    let ended = false;
    const req = request({ host: '127.0.0.1', port, path: `/api/runs/${RUN}/events` }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => (ended = true));
    });
    req.on('error', () => undefined);
    req.end();
    try {
      for (let i = 0; i < 100 && ids(text).length < 2; i++) await sleep(50);
      rmSync(path);
      for (let i = 0; i < 100 && !ended; i++) await sleep(50);
      expect(ids(text)).toEqual([1, 2, 3, 4]);
      expect(text).toContain('event: end');
    } finally {
      req.destroy();
      await a.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('/api/stream', () => {
  it('R12: sends no first message, then each change, and unsubscribes one time after the client left', async () => {
    let listener: (m: StreamMessage) => void = () => undefined;
    let unsubscribed = 0;
    const changes: ChangeSource = {
      subscribe: (fn) => {
        listener = fn;
        return () => void unsubscribed++;
      },
    };
    const a = await setup({ changes }).app;
    await a.listen({ port: 0, host: '127.0.0.1' });
    const port = (a.server.address() as { port: number }).port;
    let text = '';
    const req = request({ host: '127.0.0.1', port, path: '/api/stream' }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
    });
    req.on('error', () => undefined);
    req.end();
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(done()).toBe(true);
    };
    try {
      await until(() => text.includes('retry:'));
      listener({ type: 'runners' });
      listener({ type: 'repositories' });
      await until(() => text.includes('"repositories"'));
      const messages = [...text.matchAll(/^data: (.*)$/gm)].map((m) => m[1]);
      expect(messages).toEqual(['{"type":"runners"}', '{"type":"repositories"}']);
      expect(unsubscribed).toBe(0);
      req.destroy();
      await until(() => unsubscribed > 0);
      await new Promise((r) => setTimeout(r, 100));
      expect(unsubscribed).toBe(1);
    } finally {
      req.destroy();
      await a.close();
    }
  });
});

describe('GET /api/tasks/:id/spec/:version/translation', () => {
  const content = '## Goal\n\nText.\n\n```ts\nx\n```\n\n```mermaid\ngraph TD; A-->B\n```\n';
  const questions = [{ id: 'q1', question: 'Which?', options: ['A', 'B'], recommended: 0 }];
  const store: StoreFake = {
    spec: { getSpecVersion: async (_id, v) => (v === 2 ? specVersionRow({ version: 2, content, questions }) : null) },
    comments: { listComments: async () => [commentRow({ reply: 'Done.', replyVersion: 2 })] },
  };
  const get = async (opts: Parameters<typeof setup>[0], url: string) => {
    const { app } = setup(opts);
    return (await app).inject({ method: 'GET', url });
  };
  const url = '/api/tasks/1/spec/2/translation?lang=ru';

  it('gives [ru] texts for blocks, replies, questions, and options, and none for code and mermaid', async () => {
    const res = await get({ store, translator: new SimTranslator() }, url);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { version: number; lang: string; translations: Record<string, string> };
    expect(body.version).toBe(2);
    expect(body.lang).toBe('ru');
    expect(Object.values(body.translations).sort()).toEqual(
      ['## [ru] Goal', '[ru] A', '[ru] B', '[ru] Done.', '[ru] Text.', '[ru] Which?'].sort(),
    );
  });

  it('accepts a language of the repository and gives the list in the task detail', async () => {
    const it = '/api/tasks/1/spec/2/translation?lang=it';
    const withIt = await get({ store, translator: new SimTranslator(), task: { repo: 'a/name' } }, it);
    expect(withIt.statusCode).toBe(200);
    expect(withIt.json().lang).toBe('it');
    expect((await get({ store, translator: new SimTranslator() }, it)).statusCode).toBe(400);
    const none = await get({ store, translator: new SimTranslator(), task: { repo: 'a/none' } }, url);
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toContain('no review languages');
    const detail = (repo: string) => get({ store, task: { repo } }, '/api/tasks/1');
    expect((await detail('a/name')).json().translationLangs).toEqual(['ru', 'it']);
    expect((await detail('a/b')).json().translationLangs).toEqual(['ru']);
    expect((await detail('a/none')).json().translationLangs).toEqual([]);
  });

  it('gives 400 for an unknown language and 404 for an unknown version', async () => {
    expect(
      (await get({ store, translator: new SimTranslator() }, '/api/tasks/1/spec/2/translation?lang=de')).statusCode,
    ).toBe(400);
    expect(
      (await get({ store, translator: new SimTranslator() }, '/api/tasks/1/spec/9/translation?lang=ru')).statusCode,
    ).toBe(404);
  });

  it('gives an empty map with no translator', async () => {
    const res = await get({ store, translator: null }, url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: 2, lang: 'ru', translations: {} });
  });

  it('gives the cached part with 200 when the translator throws', async () => {
    const failing: Translator = {
      model: 'f',
      translateBlocks: async () => {
        throw new Error('down');
      },
      translateComment: async (t) => t,
    };
    const res = await get({ store, translator: failing }, url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: 2, lang: 'ru', translations: {} });
  });
});
