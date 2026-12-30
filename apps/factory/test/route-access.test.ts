import { memoryRunLogs } from './helpers/memory-run-logs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuth2Server } from 'oauth2-mock-server';
import { ZERO_USAGE, type EpicStory } from '@ai-factory/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RepositoryBootstrap } from '../src/bootstrap/bootstrap';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { Task } from '../src/domain/task';
import type { CodeHost } from '../src/code-host/code-host';
import { Redactor, RunEventLog } from '../src/events/log';
import type { RepositoryEditor } from '../src/settings/repository-editor';
import type { SettingsService } from '../src/settings/service';
import { buildHttpApp } from '../src/http/server';
import { withShownEvidence } from '../src/http/shown-evidence';
import { FileObjectStore } from '../src/storage/file-store';
import { memoryObjects } from './helpers/memory-objects';
import { login, provider, startServer } from './helpers/oidc';
import { asStore, fakeStore, repositoryRow, runRow, specVersionRow, taskRow } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const PUBLIC = 'http://factory.test';
const RUN = '00000000-0000-0000-0000-000000000002';
const story = (key: string): EpicStory => ({ key, title: key, body: 'x', acceptance: [], dependsOn: [], areas: [] });

const USERS = {
  nobody: ['nothing'],
  viewer: ['a-view'],
  approver: ['a-approve'],
  admin: ['factory-admins'],
} as const;
type UserName = keyof typeof USERS;

describe('route access', () => {
  let idp: OAuth2Server;
  let dir = '';
  let roles: string[] = [];
  const sessions = {} as Record<UserName | 'none', string>;
  const workflowSignals = fakeWorkflowSignals();
  const flowRepos: (string[] | null)[] = [];
  let rechecks = 0;
  const settingsCalls: string[] = [];
  const settingsStub = {
    readFile: async () => {
      settingsCalls.push('read');
      return { text: '', hash: '' };
    },
    validate: () => {
      settingsCalls.push('validate');
      return { errors: [] };
    },
    reload: async () => {
      settingsCalls.push('reload');
      return { applied: true, errors: [] };
    },
    save: async () => {
      settingsCalls.push('save');
      return { applied: true, errors: [], hash: '' };
    },
    history: async () => {
      settingsCalls.push('history');
      return [];
    },
    isHistoryName: () => true,
    historyFile: async () => {
      settingsCalls.push('historyFile');
      return { name: 'x', text: '' };
    },
  };
  const editorCalls: string[] = [];
  const environmentChecks: string[] = [];
  const editorStub = Object.fromEntries(
    ['preview', 'installations', 'check', 'label', 'export', 'import'].map((name) => [
      name,
      async () => {
        editorCalls.push(name);
        return {};
      },
    ]),
  );
  let app: Awaited<ReturnType<typeof buildHttpApp>>;
  let storeError: Error | null = null;

  const tasks: Task[] = [
    taskRow({ id: 1, repo: 'org/a', state: 'spec_review', workflowId: 'wf-1' }),
    taskRow({ id: 2, repo: 'org/b', state: 'spec_review', workflowId: 'wf-2' }),
    taskRow({ id: 3, repo: 'org/a', kind: 'epic', state: 'stories_running', workflowId: 'wf-3' }),
    taskRow({ id: 4, repo: 'org/a', kind: 'story', epicId: 3, storyKey: 's1', story: story('s1'), workflowId: 'wf-4' }),
    taskRow({
      id: 5,
      repo: 'org/b',
      kind: 'story',
      epicId: 3,
      storyKey: 'fix',
      story: story('fix'),
      workflowId: 'wf-5',
    }),
    taskRow({ id: 6, repo: 'org/b', kind: 'epic', state: 'stories_running', workflowId: 'wf-6' }),
    taskRow({ id: 7, repo: 'org/a', kind: 'story', epicId: 6, storyKey: 's1', story: story('s1'), workflowId: 'wf-7' }),
  ];

  beforeAll(async () => {
    process.env.X = 'secret';
    idp = await startServer();
    idp.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = roles;
    });
    dir = mkdtempSync(join(tmpdir(), 'route-access-'));
    const path = join(dir, 'run.jsonl');
    new RunEventLog(path, 1, RUN, new Redactor([])).emit('agent', {
      type: 'run.finished',
      outcome: 'succeeded',
      durationMs: 1,
      usage: ZERO_USAGE,
    });
    const plan = { stories: [story('s1')] };
    const files = new FileObjectStore(dir);
    app = await buildHttpApp({
      objects: {
        ...memoryObjects('file').store,
        get: async (key) => {
          if (storeError) throw storeError;
          return files.get(key);
        },
      },
      holder: new ConfigHolder({
        dashboardDir: '/no/such/dir',
        dataDir: dir,
        publicUrl: PUBLIC,
        reports: { defaultFrom: '-30 days' },
        temporal: { uiUrl: 'http://t', namespace: 'default' },
        runners: [],
        translation: { languages: [] },
        repositories: [
          { repo: 'org/a', runsOn: [], access: { viewers: ['a-view'], approvers: ['a-approve'] } },
          { repo: 'org/b', runsOn: [], access: { viewers: ['b-view'], approvers: [] } },
        ],
        admins: ['factory-admins'],
        authProviders: [provider('kc', idp.issuer.url as string)],
        sessionKey: 'ab'.repeat(32),
      } as unknown as Config),
      store: asStore(
        fakeStore({
          tasks: {
            getTask: async (id) => tasks.find((t) => t.id === id) ?? null,
            taskRepos: async () => [...new Set(tasks.map((t) => t.repo))],
            listLiveTasks: async (repos) => tasks.filter((t) => t.kind !== 'story' && repos.includes(t.repo)),
            finishedTasks: async (f) => tasks.filter((t) => t.kind !== 'story' && f.repos.includes(t.repo)),
            countFinished: async () => 0,
            countTasks: async (repos) => tasks.filter((t) => repos.includes(t.repo)).length,
            getTaskExtra: async () => ({ pipeline: null, specChanges: 0, approvedSpec: { version: 1 } }) as never,
          },
          stories: {
            listStories: async (epicId) => tasks.filter((t) => t.epicId === epicId),
            stateLog: async () => new Map(),
          },
          repositories: {
            listRepositories: async () => [repositoryRow({ repo: 'org/a' }), repositoryRow({ repo: 'org/b' })],
          },
          reports: {
            flowFacts: async (repos) => {
              flowRepos.push(repos);
              return { tasks: [], log: [], logSince: null, openPrs: 0, spendUsd: 0, codeRuns: [], prRounds: [] };
            },
          },
          runLogs: memoryRunLogs(() => true).repo,
          runs: {
            getRun: async (id) => (id === RUN ? { ...runRow({ id: RUN, taskId: 1 }), logPath: path } : null),
            listRuns: async () => [],
            checkpointVersion: async () => 0,
          },
          prs: { listTaskRepos: async () => [], listPrReviews: async () => [], listPrRounds: async () => [] },
          spec: {
            latestSpec: async () => ({ version: 1, content: '## Goal\n\nx\n' }),
            listSpecVersions: async () => [],
            listProblems: async () => [],
            getSpecVersion: async () =>
              specVersionRow({
                version: 1,
                content: '## Goal\n\nx\n',
                plan,
                questions: [{ id: 'q1', question: 'Which?', options: ['A', 'B'], recommended: 0 }],
              }),
            saveAnswers: async () => undefined,
          },
          comments: {
            listComments: async () => [],
            openComments: async () => [],
            addComment: async (c) => ({ id: 9, ...c }) as never,
            resolveComment: async () => true,
            removeOpenComment: async () => true,
          },
          onboarding: { getOnboarding: async () => null },
          environmentChecks: {
            startEnvironmentCheck: async (repo) => {
              environmentChecks.push(repo);
              return true;
            },
          },
        }),
      ),
      workflows: fakeWorkflowStarter(),
      signals: workflowSignals.signals,
      recheckRepositories: async () => void rechecks++,
      settings: settingsStub as unknown as SettingsService,
      editor: editorStub as unknown as RepositoryEditor,
      bootstrap: {
        openPullRequest: async () => ({ kind: 'write_off' }),
        openPullRequestOf: async () => null,
        serial: (_repo: string, job: () => Promise<unknown>) => job(),
      } as unknown as RepositoryBootstrap,
      codeHost: {} as CodeHost,
      changes: { subscribe: () => () => undefined },
    });
    for (const [name, r] of Object.entries(USERS)) {
      roles = [...r];
      sessions[name as UserName] = (await login(app)).session;
    }
  });
  afterAll(async () => {
    await app.close();
    await idp.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const as = (user: UserName, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      payload,
      headers: { origin: PUBLIC },
      cookies: { factory_session: sessions[user] },
    });

  it('T1: filters the task list and the repository list', async () => {
    const repos = async (user: UserName, url: string) =>
      ((await as(user, 'GET', url)).json() as { repo: string }[]).map((x) => x.repo);
    for (const url of ['/api/tasks/live', '/api/repositories']) {
      expect(await repos('nobody', url)).toEqual([]);
      expect(new Set(await repos('viewer', url))).toEqual(new Set(['org/a']));
      expect(new Set(await repos('approver', url))).toEqual(new Set(['org/a']));
      expect(new Set(await repos('admin', url))).toEqual(new Set(['org/a', 'org/b']));
      expect((await app.inject({ url })).statusCode).toBe(401);
    }
  });

  it('T1: filters the finished tasks by the visible repositories', async () => {
    const finished = async (user: UserName, query = '') => {
      const r = (await as(user, 'GET', `/api/tasks/finished?limit=10${query}`)).json() as {
        tasks: { repo: string }[];
        total: number;
      };
      return { repos: new Set(r.tasks.map((t) => t.repo)), total: r.total };
    };
    expect(await finished('nobody')).toEqual({ repos: new Set(), total: 0 });
    expect((await finished('viewer')).repos).toEqual(new Set(['org/a']));
    expect((await finished('viewer', '&repo=org/b')).repos).toEqual(new Set(['org/a']));
    expect((await finished('admin')).repos).toEqual(new Set(['org/a', 'org/b']));
  });

  it('T2: gives the visible repositories to the flow report', async () => {
    flowRepos.length = 0;
    await as('viewer', 'GET', '/api/reports/flow');
    await as('nobody', 'GET', '/api/reports/flow');
    await as('admin', 'GET', '/api/reports/flow');
    expect(flowRepos).toEqual([['org/a'], [], null]);
    const hidden = await as('viewer', 'GET', '/api/reports/flow?repo=org/b');
    expect(hidden.statusCode).toBe(400);
    expect(hidden.json().error).toBe('The repository org/b is not in factory.yaml.');
    expect((await as('viewer', 'GET', '/api/reports/flow?repo=org/a')).statusCode).toBe(200);
  });

  const missing = '/api/tasks/99';
  const viewerRoutes: ['GET' | 'POST' | 'DELETE', string, object?][] = [
    ['GET', ''],
    ['GET', '/state'],
    ['POST', '/comments', { version: 1, body: 'x' }],
    ['POST', '/comments/2/resolve'],
    ['POST', '/spec/answers', { version: 1, answers: [{ questionId: 'q1', choice: 0 }] }],
  ];
  const approverRoutes: ['GET' | 'POST' | 'DELETE', string, object?][] = [
    ['POST', '/spec/approve', { version: 1 }],
    ['POST', '/spec/request-changes'],
    ['POST', '/stop'],
    ['POST', '/retry'],
    ['POST', '/cancel'],
    ['POST', '/epic/action', { action: 'retry_sync' }],
    ['POST', '/problem/resolve', { action: 'continue', instruction: 'x' }],
  ];

  it('serves a screenshot only to a user who can view the task', async () => {
    const file = `${'a'.repeat(64)}.png`;
    for (const id of [1, 2]) {
      mkdirSync(join(dir, 'screenshots', String(id)), { recursive: true });
      writeFileSync(join(dir, 'screenshots', String(id), file), 'bytes');
    }
    const ok = await as('viewer', 'GET', `/api/tasks/1/screenshots/${file}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private',
    });
    for (const url of [
      `/api/tasks/2/screenshots/${file}`,
      `/api/tasks/1/screenshots/${'b'.repeat(64)}.png`,
      '/api/tasks/1/screenshots/..%2F2%2Fsecret.png',
    ]) {
      expect((await as('viewer', 'GET', url)).statusCode, url).toBe(404);
    }
  });

  it('gives 500 with no reason of the store when the store cannot read a screenshot', async () => {
    storeError = Object.assign(new Error('AuthorizationFailure in container x'), { statusCode: 403 });
    try {
      const r = await as('viewer', 'GET', `/api/tasks/1/screenshots/${'b'.repeat(64)}.png`);
      expect(r.statusCode).toBe(500);
      expect(r.body).not.toContain('AuthorizationFailure');
    } finally {
      storeError = null;
    }
  });

  it('shows the evidence with addresses of the factory, or a mark for a removed file', async () => {
    const [kept, gone] = [`${'c'.repeat(64)}.png`, `${'d'.repeat(64)}.png`];
    mkdirSync(join(dir, 'screenshots', '1'), { recursive: true });
    writeFileSync(join(dir, 'screenshots', '1', kept), 'bytes');
    const evidence = `![A](screenshots/${kept}) ![B](screenshots/${gone})`;
    const [run] = await withShownEvidence(new FileObjectStore(dir), 1, [{ ...runRow(), evidence }]);
    expect(run?.evidence).toBe(
      `![A](/api/tasks/1/screenshots/${kept}) [Screenshot not available: B: no longer stored]`,
    );
  });

  it('lists the store once for all runs, and never when no run has a screenshot', async () => {
    const [a, b] = [`${'c'.repeat(64)}.png`, `${'d'.repeat(64)}.png`];
    const memory = memoryObjects('s3', { [`screenshots/1/${a}`]: 'bytes' });
    await withShownEvidence(memory.store, 1, [{ ...runRow(), evidence: 'No image.' }, { ...runRow() }]);
    expect(memory.listed).toEqual([]);
    const runs = await withShownEvidence(memory.store, 1, [
      { ...runRow(), evidence: `![A](screenshots/${a})` },
      { ...runRow(), evidence: `![B](screenshots/${b})` },
    ]);
    expect(memory.listed).toEqual(['screenshots/1/']);
    expect(runs.map((r) => r.evidence)).toEqual([
      `![A](/api/tasks/1/screenshots/${a})`,
      '[Screenshot not available: B: no longer stored]',
    ]);
  });

  it.each([
    [
      'fails',
      () => {
        throw new Error('access denied');
      },
    ],
    ['does not end', () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) })],
  ])('keeps the image addresses when the list of the store %s', async (_name, list) => {
    vi.useFakeTimers();
    try {
      const file = `${'c'.repeat(64)}.png`;
      const shown = withShownEvidence({ ...memoryObjects().store, list }, 1, [
        { ...runRow(), evidence: `![A](screenshots/${file})` },
      ]);
      await vi.advanceTimersByTimeAsync(5000);
      expect((await shown)[0]?.evidence).toBe(`![A](/api/tasks/1/screenshots/${file})`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an <img> tag of the evidence as a Markdown image, because the page shows no HTML', async () => {
    const file = `${'c'.repeat(64)}.png`;
    mkdirSync(join(dir, 'screenshots', '1'), { recursive: true });
    writeFileSync(join(dir, 'screenshots', '1', file), 'bytes');
    const evidence = `<p><img src="screenshots/${file}" alt="A"></p>`;
    const [run] = await withShownEvidence(new FileObjectStore(dir), 1, [{ ...runRow(), evidence }]);
    expect(run?.evidence).toBe(`<p>![A](/api/tasks/1/screenshots/${file})</p>`);
  });

  it('T3: gives 404 for a hidden task, the same as for a missing task', async () => {
    for (const [method, path, body] of [...viewerRoutes, ...approverRoutes]) {
      const gone = await as('viewer', method, `${missing}${path}`, body);
      const hidden = await as('viewer', method, `/api/tasks/2${path}`, body);
      expect(hidden.statusCode, `${method} ${path}`).toBe(404);
      expect(hidden.body).toBe(gone.body);
    }
  });

  it('T4: gives 403 to a viewer on an approver route and sends no signal', async () => {
    workflowSignals.sent.length = 0;
    for (const [method, path, body] of approverRoutes) {
      expect((await as('viewer', method, `/api/tasks/1${path}`, body)).statusCode, `${method} ${path}`).toBe(403);
    }
    expect(workflowSignals.sent).toEqual([]);
    for (const [method, path, body] of approverRoutes) {
      const r = await as('approver', method, `/api/tasks/1${path}`, body);
      expect([403, 404], `${method} ${path}`).not.toContain(r.statusCode);
    }
  });

  it('T5: lets a viewer read, comment, and answer', async () => {
    for (const [method, path, body] of viewerRoutes) {
      expect((await as('viewer', method, `/api/tasks/1${path}`, body)).statusCode, `${method} ${path}`).toBe(200);
    }
  });

  it('T6: starts the live log only for a user who can view the task', async () => {
    const url = `/api/runs/${RUN}/events`;
    expect((await as('nobody', 'GET', url)).statusCode).toBe(404);
    const ok = await as('viewer', 'GET', url);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('event: end');
  });

  it('lets only an admin use the settings', async () => {
    const calls = [
      ['GET', '/api/settings', undefined],
      ['POST', '/api/settings/validate', { text: 'a: 1' }],
      ['POST', '/api/settings/reload', undefined],
      ['PUT', '/api/settings', { text: 'a: 1', hash: 'a'.repeat(64) }],
      ['GET', '/api/settings/history', undefined],
      ['GET', '/api/settings/history/factory.20261119T101500Z.yaml', undefined],
    ] as const;
    for (const [method, url, body] of calls) {
      for (const user of ['nobody', 'viewer', 'approver'] as const) {
        expect((await as(user, method, url, body)).statusCode).toBe(403);
      }
    }
    expect(settingsCalls).toEqual([]);
    for (const [method, url, body] of calls) expect((await as('admin', method, url, body)).statusCode).toBe(200);
    expect(settingsCalls).toEqual(['read', 'validate', 'reload', 'save', 'history', 'historyFile']);
  });

  it('lets only an admin use the repository edits', async () => {
    const item = { item: { repo: 'org/a' } };
    const calls = [
      ['POST', '/api/settings/repositories/preview', { op: 'remove', items: ['org/a'] }],
      ['GET', '/api/settings/repositories/installations?app=x', undefined],
      ['POST', '/api/settings/repositories/check', item],
      ['POST', '/api/settings/repositories/label', item],
      ['POST', '/api/settings/repositories/export', { mode: 'written' }],
      ['POST', '/api/settings/repositories/import', { text: 'repo: a/b' }],
    ] as const;
    for (const [method, url, body] of calls) {
      for (const user of ['nobody', 'viewer', 'approver'] as const) {
        expect((await as(user, method, url, body)).statusCode).toBe(403);
      }
    }
    expect(editorCalls).toEqual([]);
    for (const [method, url, body] of calls) expect((await as('admin', method, url, body)).statusCode).toBe(200);
    expect(editorCalls).toEqual(['preview', 'installations', 'check', 'label', 'export', 'import']);
  });

  it('gives the settings schema only to an admin', async () => {
    for (const user of ['nobody', 'viewer', 'approver'] as const) {
      expect((await as(user, 'GET', '/api/settings/schema')).statusCode).toBe(403);
    }
    const ok = await as('admin', 'GET', '/api/settings/schema');
    expect(ok.statusCode).toBe(200);
    expect(Object.keys(JSON.parse(ok.body))).toEqual(['file', 'repository']);
  });

  it('R7, R16: lets only an admin use the bootstrap', async () => {
    for (const user of ['nobody', 'viewer', 'approver'] as const) {
      expect((await as(user, 'POST', '/api/repositories/org/a/bootstrap')).statusCode).toBe(403);
      expect((await as(user, 'GET', '/api/repositories/org/a/bootstrap')).statusCode).toBe(403);
    }
    expect((await as('admin', 'POST', '/api/repositories/org/a/bootstrap')).statusCode).toBe(409);
    expect((await as('admin', 'GET', '/api/repositories/org/a/bootstrap')).json()).toEqual({ pr: null });
  });

  it('T7: lets only an admin recheck', async () => {
    const before = rechecks;
    const denied = await as('approver', 'POST', '/api/repositories/recheck');
    expect(denied.statusCode).toBe(403);
    expect(rechecks).toBe(before);
    expect((await as('admin', 'POST', '/api/repositories/recheck')).statusCode).toBe(200);
    expect(rechecks).toBe(before + 1);
  });

  it('lets only an admin start an environment check', async () => {
    const url = '/api/repositories/org/a/environment-check';
    for (const user of ['nobody', 'viewer', 'approver'] as const) {
      const denied = await as(user, 'POST', url);
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toEqual({ error: 'Only an admin can check the environment.' });
    }
    expect(environmentChecks).toEqual([]);
    expect((await as('admin', 'POST', url)).statusCode).toBe(202);
    expect(environmentChecks).toEqual(['org/a']);
  });

  it('T8: hides the stories of a hidden repository', async () => {
    const detail = async (user: UserName, id: number) =>
      (await as(user, 'GET', `/api/tasks/${id}`)).json() as {
        epic: { stories: { taskId: number | null }[]; fixStories: { key: string }[] } | null;
        story: { epicTaskId: number } | null;
      };
    const viewer = await detail('viewer', 3);
    expect(viewer.epic?.fixStories).toEqual([]);
    expect(viewer.epic?.stories.map((s) => s.taskId)).toEqual([4]);
    expect((await detail('admin', 3)).epic?.fixStories.map((s) => s.key)).toEqual(['fix']);
    expect((await detail('viewer', 7)).story).toBeNull();
    expect((await detail('admin', 7)).story?.epicTaskId).toBe(6);
  });
});
