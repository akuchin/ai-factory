import { memoryRunLogs } from './helpers/memory-run-logs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuth2Server } from 'oauth2-mock-server';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { Redactor } from '../src/events/log';
import { memoryObjects } from './helpers/memory-objects';
import { buildHttpApp } from '../src/http/server';
import type { SettingsService } from '../src/settings/service';
import { login, provider, startServer } from './helpers/oidc';
import { asStore, repositoryRow, runRow, specVersionRow, taskRow } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const PUBLIC = 'http://factory.test';
const SECRET = 'sk-very-secret-value';
const RUN_FILE = '00000000-0000-0000-0000-000000000001';
const RUN_STORE = '00000000-0000-0000-0000-000000000002';
const RUN_OTHER = '00000000-0000-0000-0000-000000000003';
const RUN_FAILED = '00000000-0000-0000-0000-000000000004';
const RUN_TOOLS = '00000000-0000-0000-0000-000000000005';

const report = (over: Partial<EnvironmentCheckReport> = {}): EnvironmentCheckReport => ({
  repo: 'org/a',
  branch: 'default',
  sha: 'abc',
  state: 'failed',
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:01:00.000Z',
  runner: 'local',
  image: null,
  secrets: false,
  steps: [
    {
      id: 'prepare',
      status: 'fail',
      exitCode: 1,
      seconds: 2,
      detail: 'failed',
      tail: [`token ${SECRET}`],
      findings: [],
    },
  ],
  notFound: [],
  error: null,
  ...over,
});

describe('diagnostics routes', () => {
  let idp: OAuth2Server;
  let dir = '';
  let roles: string[] = [];
  const sessions = {} as Record<'viewer' | 'nobody', string>;
  let app: Awaited<ReturnType<typeof buildHttpApp>>;

  const jsonl = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      JSON.stringify({ seq: i + 1, type: 'log', level: 'info', text: `line ${i + 1}${i === 0 ? ` ${SECRET}` : ''}` }),
    ).join('\n');

  beforeAll(async () => {
    idp = await startServer();
    idp.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = roles;
    });
    dir = mkdtempSync(join(tmpdir(), 'diagnostics-'));
    const filePath = join(dir, 'run.jsonl');
    writeFileSync(filePath, `${jsonl(300)}\n`);
    const toolsPath = join(dir, 'tools.jsonl');
    writeFileSync(
      toolsPath,
      `${JSON.stringify({ seq: 1, type: 'tool.call', callId: 'c', name: 'Bash', input: `curl -H ${SECRET}` })}\n`,
    );
    const tasks = [
      taskRow({ id: 1, repo: 'org/a', state: 'failed', step: 'code', error: `boom ${SECRET}`, workflowId: 'wf-1' }),
      taskRow({ id: 2, repo: 'org/b', state: 'failed', workflowId: 'wf-2' }),
      taskRow({ id: 3, repo: 'org/a', state: 'coding', workflowId: 'wf-3' }),
    ];
    const runs = [
      { ...runRow({ id: RUN_FILE, taskId: 1 }), logPath: filePath },
      { ...runRow({ id: RUN_STORE, taskId: 1 }), logPath: join(dir, 'gone.jsonl') },
      { ...runRow({ id: RUN_OTHER, taskId: 2 }), logPath: filePath },
      { ...runRow({ id: RUN_TOOLS, taskId: 1 }), logPath: toolsPath },
    ];
    const objects = memoryObjects('s3', { [`1/${RUN_STORE}.jsonl`]: `${jsonl(3)}\n` }).store;
    const store = {
      runLogs: memoryRunLogs().repo,
      tasks: { getTask: async (id: number) => tasks.find((t) => t.id === id) ?? null },
      runs: {
        getRun: async (id: string) => runs.find((r) => r.id === id) ?? null,
        listRuns: async (taskId: number) =>
          taskId === 1
            ? [
                runRow({ id: RUN_FAILED, taskId: 1, state: 'failed', error: `run failed ${SECRET}` }),
                runRow({
                  id: 'early',
                  taskId: 1,
                  step: 'base-commit',
                  kind: 'baseline',
                  state: 'failed',
                  startedAt: '2030-01-01T00:00:00.000Z',
                }),
                runRow({
                  id: RUN_FILE,
                  taskId: 1,
                  role: 'review',
                  state: 'succeeded',
                  findings: [{ source: 'review', severity: 'blocking', title: 'Bug' }],
                }),
              ]
            : [],
      },
      repositories: {
        listRepositories: async () => [
          repositoryRow({
            repo: 'org/a',
            checks: [{ id: 'token_valid', title: 'Token', status: 'ok', detail: `ok ${SECRET}` }],
            environmentCheck: report(),
          }),
        ],
      },
      environmentChecks: {
        getEnvironmentCheck: async () => null,
        getBaselineCheck: async (_repo: string, sha: string) =>
          sha === 'sha2'
            ? {
                repo: 'org/a',
                baseSha: sha,
                passed: false,
                findings: [],
                logTail: [`red ${SECRET}`],
                seconds: 5,
                checkedAt: new Date('2026-01-01T00:00:00.000Z'),
              }
            : null,
      },
      spec: {
        listSpecVersions: async (taskId: number) =>
          taskId === 1
            ? [specVersionRow({ version: 1, baseSha: 'old' }), specVersionRow({ version: 2, baseSha: 'sha2' })]
            : [],
        listProblems: async () => [],
      },
    };
    app = await buildHttpApp({
      holder: new ConfigHolder({
        dashboardDir: '/no/such/dir',
        publicUrl: PUBLIC,
        reports: { defaultFrom: '-30 days' },
        temporal: { uiUrl: 'http://t', namespace: 'default' },
        runners: [],
        translation: { languages: [] },
        repositories: [
          { repo: 'org/a', runsOn: [], access: { viewers: ['a-view'], approvers: [] } },
          { repo: 'org/b', runsOn: [], access: { viewers: ['b-view'], approvers: [] } },
        ],
        admins: [],
        authProviders: [provider('kc', idp.issuer.url as string)],
        sessionKey: 'ab'.repeat(32),
      } as unknown as Config),
      store: asStore(store as never),
      signals: fakeWorkflowSignals().signals,
      workflows: fakeWorkflowStarter(),
      recheckRepositories: async () => undefined,
      settings: {} as SettingsService,
      objects,
      redactor: new Redactor(['DIAG_SECRET'], { DIAG_SECRET: SECRET }),
      changes: { subscribe: () => () => undefined },
    });
    for (const [name, r] of Object.entries({ viewer: ['a-view'], nobody: ['nothing'] })) {
      roles = r;
      sessions[name as 'viewer' | 'nobody'] = (await login(app)).session;
    }
  });
  afterAll(async () => {
    await app.close();
    await idp.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (user: 'viewer' | 'nobody', url: string) =>
    app.inject({ method: 'GET', url, cookies: { factory_session: sessions[user] } });

  it('R1: returns the checks and the report, 404 with no access or for an unknown repository', async () => {
    const r = await get('viewer', '/api/repositories/org/a/checks');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      repo: 'org/a',
      checks: [{ id: 'token_valid' }],
      environmentCheck: { state: 'failed' },
    });
    expect((await get('nobody', '/api/repositories/org/a/checks')).statusCode).toBe(404);
    expect((await get('viewer', '/api/repositories/org/b/checks')).statusCode).toBe(404);
    expect((await get('viewer', '/api/repositories/org/zzz/checks')).statusCode).toBe(404);
  });

  it('R2: returns the tail, filters, and checks the input', async () => {
    const lines = async (q: string, id = RUN_FILE) =>
      (await get('viewer', `/api/runs/${id}/log${q}`)).json().lines as string[];
    const all = await lines('');
    expect(all).toHaveLength(100);
    expect(all.at(-1)).toBe('[info] line 300');
    expect(await lines('?tail=5')).toHaveLength(5);
    expect(await lines('?grep=LINE 17&tail=500')).toHaveLength(11);
    expect((await get('viewer', `/api/runs/${RUN_FILE}/log?tail=0`)).statusCode).toBe(400);
    expect((await get('viewer', `/api/runs/${RUN_FILE}/log?tail=501`)).statusCode).toBe(400);
    expect((await get('viewer', '/api/runs/abc/log')).statusCode).toBe(400);
    expect((await get('viewer', `/api/runs/${RUN_OTHER}/log`)).statusCode).toBe(404);
    expect((await get('nobody', `/api/runs/${RUN_FILE}/log`)).statusCode).toBe(404);
    expect((await get('viewer', '/api/runs/00000000-0000-0000-0000-0000000000ff/log')).statusCode).toBe(404);
  });

  it('gives the full log only for full=true, with the secrets hidden', async () => {
    const log = async (q: string) => (await get('viewer', `/api/runs/${RUN_TOOLS}/log${q}`)).json();
    const full = await log('?full=true');
    expect(full).toMatchObject({ lines: ['tool Bash: curl -H ***'], omitted: 0 });
    for (const q of ['', '?full=false']) {
      const short = await log(q);
      expect(short.lines).toEqual(['tool Bash']);
      expect(short).not.toHaveProperty('omitted');
    }
    expect((await get('viewer', `/api/runs/${RUN_TOOLS}/log?full=1`)).statusCode).toBe(400);
  });

  it('R2: reads a log that is only in the run log store', async () => {
    const r = (await get('viewer', `/api/runs/${RUN_STORE}/log`)).json();
    expect(r.lines).toHaveLength(3);
    expect(r.finished).toBe(false);
  });

  it('R4: returns the failure summary with the baseline', async () => {
    const r = await get('viewer', '/api/tasks/1/failure');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      taskId: 1,
      failed: true,
      step: 'code',
      failedRun: { id: RUN_FAILED },
      baseSha: 'sha2',
      baseline: { passed: false, seconds: 5, checkedAt: '2026-01-01T00:00:00.000Z' },
      findings: [{ title: 'Bug' }],
    });
    const none = (await get('viewer', '/api/tasks/3/failure')).json();
    expect(none).toMatchObject({ failed: false, baseSha: null, baseline: null, failedRun: null });
    expect((await get('nobody', '/api/tasks/1/failure')).statusCode).toBe(404);
    expect((await get('viewer', '/api/tasks/2/failure')).statusCode).toBe(404);
  });

  it('R5: hides a secret in every answer', async () => {
    const urls = [
      '/api/repositories/org/a/checks',
      `/api/runs/${RUN_FILE}/log?tail=500`,
      `/api/runs/${RUN_STORE}/log`,
      '/api/tasks/1/failure',
    ];
    for (const url of urls) {
      const body = (await get('viewer', url)).body;
      expect(body).not.toContain(SECRET);
      expect(body).toContain('***');
    }
  });
});

describe('diagnostics rate limit', () => {
  let idp: OAuth2Server;
  let sub = 'user-one';
  let app: Awaited<ReturnType<typeof buildHttpApp>>;
  const sessions = {} as Record<'one' | 'two', string>;

  beforeAll(async () => {
    idp = await startServer();
    idp.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['a-view'];
      token.payload.sub = sub;
    });
    idp.service.on('beforeUserinfo', (response) => {
      response.body = { ...response.body, sub };
    });
    const store = {
      repositories: { listRepositories: async () => [repositoryRow({ repo: 'org/a' })] },
      environmentChecks: { getEnvironmentCheck: async () => null },
    };
    app = await buildHttpApp({
      holder: new ConfigHolder({
        dashboardDir: '/no/such/dir',
        publicUrl: PUBLIC,
        reports: { defaultFrom: '-30 days' },
        temporal: { uiUrl: 'http://t', namespace: 'default' },
        runners: [],
        translation: { languages: [] },
        repositories: [{ repo: 'org/a', runsOn: [], access: { viewers: ['a-view'], approvers: [] } }],
        admins: [],
        authProviders: [provider('kc', idp.issuer.url as string)],
        sessionKey: 'ab'.repeat(32),
      } as unknown as Config),
      store: asStore(store as never),
      signals: fakeWorkflowSignals().signals,
      workflows: fakeWorkflowStarter(),
      recheckRepositories: async () => undefined,
      settings: {} as SettingsService,
      objects: memoryObjects().store,
      redactor: new Redactor([]),
      changes: { subscribe: () => () => undefined },
    });
    for (const name of ['one', 'two'] as const) {
      sub = `user-${name}`;
      const l = await login(app);
      sessions[name] = l.session;
    }
  });
  afterAll(async () => {
    await app.close();
    await idp.stop();
  });

  const get = (user: 'one' | 'two', url: string) =>
    app.inject({ method: 'GET', url, cookies: { factory_session: sessions[user] } });

  it('R8: gives 429 after 60 requests, only for this user and only on the diagnostic routes', async () => {
    const url = '/api/repositories/org/a/checks';
    for (let i = 0; i < 60; i++) expect((await get('one', url)).statusCode).toBe(200);
    const over = await get('one', url);
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toEqual(expect.any(String));
    expect((await get('two', url)).statusCode).toBe(200);
    expect((await get('one', '/api/tasks')).statusCode).not.toBe(429);
  });
});
