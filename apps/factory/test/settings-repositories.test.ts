import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CandidateCheckDto, RepositoryImportDto, RepositoryPreviewDto } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfigText } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import type { CodeHost } from '../src/code-host/code-host';
import { buildHttpApp } from '../src/http/server';
import { RepositoryEditor } from '../src/settings/repository-editor';
import { SettingsService } from '../src/settings/service';
import type { Tracker } from '../src/tracker/tracker';
import { asStore, fakeStore, taskRow } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const SECRET = 'sentinel-secret-value';
const ENV = {
  FACTORY_DATABASE_URL: 'postgres://user:db-password-value@x/db',
  ONE_TOKEN: SECRET,
  APP_ID: '12345',
  APP_KEY: `${SECRET}-key`,
};

const FILE = `# The settings of the factory.
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
runners:
  - { name: sim-1, type: simulated, host: local, slots: 1, labels: [fast] }
github:
  write: true
  apps:
    personal: { appIdEnv: APP_ID, privateKeyEnv: APP_KEY }

repositories:
  # The first repository.
  - { repo: org/one, tokenEnv: ONE_TOKEN, label: factory }
  # The second repository.
  - repo: org/two
    tokenEnv: TWO_TOKEN   # not set
    label: go

# The end.
pollIntervalSeconds: 30
`;

const probeOk =
  <T>(value: T) =>
  async () => ({ ok: true as const, value });

function setup(opts: { text?: string; live?: ReturnType<typeof taskRow>[]; write?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'repo-edit-'));
  const path = join(dir, 'factory.yaml');
  const text = opts.text ?? FILE;
  writeFileSync(path, text);
  const parsed = parseConfigText(text, ENV);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const holder = new ConfigHolder(parsed.config);
  const settings = new SettingsService({ holder, path, env: ENV });
  const labels: string[] = [];
  const calls: string[] = [];
  const codeHost = {
    write: opts.write ?? true,
    missingEnv: () => null,
    probeUser: probeOk({ login: 'bot' }),
    probeRepository: probeOk({ fullName: 'org/x', isPrivate: true, push: true }),
    probeCiRead: probeOk({ forbidden: [] }),
    probePullRequestList: probeOk(null),
    probeConfigFolder: probeOk({ entries: 3, read: async () => null }),
    createLabel: async (_r: unknown, name: string) => {
      calls.push('createLabel');
      if (labels.includes(name)) return { created: false };
      labels.push(name);
      return { created: true };
    },
    listInstallationRepositories: async () => {
      calls.push('installations');
      return [
        {
          id: 9,
          account: 'org',
          settingsUrl: 'https://github.com/settings/installations/9',
          repositories: [
            { repo: 'org/one', private: true },
            { repo: 'Org/New', private: false },
          ],
        },
      ];
    },
  } as unknown as CodeHost;
  const stored: string[] = [];
  const tracker = {
    probeTrigger: async () => {
      calls.push('probeTrigger');
      return { ok: true as const, value: null };
    },
  } as unknown as Tracker;
  const store = asStore(
    fakeStore({
      tasks: { listLiveTasks: async (repos: string[]) => (opts.live ?? []).filter((t) => repos.includes(t.repo)) },
      repositories: { setRepoChecks: async (repo: string) => void stored.push(repo) },
    } as never),
  );
  const editor = new RepositoryEditor({
    settings,
    holder,
    store,
    tracker,
    codeHost,
    env: ENV,
  });
  return {
    dir,
    path,
    holder,
    settings,
    editor,
    store,
    codeHost,
    tracker,
    stored,
    calls,
    labels,
    read: () => readFileSync(path, 'utf8'),
  };
}

async function appFor(s: ReturnType<typeof setup>) {
  const http = await buildHttpApp({
    holder: s.holder,
    store: s.store,
    signals: fakeWorkflowSignals().signals,
    workflows: fakeWorkflowStarter(),
    recheckRepositories: async () => undefined,
    settings: s.settings,
    editor: s.editor,
    changes: { subscribe: () => () => undefined },
  });
  const post = (url: string, payload: object) =>
    http.inject({ method: 'POST', url: `/api/settings/repositories/${url}`, payload });
  return { http, post };
}

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
  vi.spyOn(console, 'warn').mockImplementation((...a) => void logs.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());

const preview = async (post: Awaited<ReturnType<typeof appFor>>['post'], body: object) => {
  const r = await post('preview', body);
  return { status: r.statusCode, body: r.json() as RepositoryPreviewDto & { error?: string } };
};

describe('preview', () => {
  it('T1: adds, replaces, and removes only the items', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const add = await preview(post, { op: 'add', items: [{ repo: 'org/three', tokenEnv: 'ONE_TOKEN' }] });
    expect(add.status).toBe(200);
    expect(add.body.text).toBe(
      FILE.replace('\n# The end.', '  - repo: org/three\n    tokenEnv: ONE_TOKEN\n\n# The end.'),
    );

    const replace = await preview(post, { op: 'replace', items: [{ repo: 'ORG/TWO', tokenEnv: 'ONE_TOKEN' }] });
    expect(replace.body.text).toBe(
      FILE.replace(
        '  - repo: org/two\n    tokenEnv: TWO_TOKEN   # not set\n    label: go\n',
        '  - repo: ORG/TWO\n    tokenEnv: ONE_TOKEN\n',
      ),
    );

    const first = await preview(post, {
      op: 'replace',
      items: [{ repo: 'org/one', tokenEnv: 'ONE_TOKEN', label: 'x' }],
    });
    expect(first.body.text).toContain('# The first repository.\n  - repo: org/one');

    const remove = await preview(post, { op: 'remove', items: ['Org/Two'] });
    expect(remove.body.text).toBe(
      FILE.replace(
        '  # The second repository.\n  - repo: org/two\n    tokenEnv: TWO_TOKEN   # not set\n    label: go\n',
        '',
      ),
    );
    expect(s.read()).toBe(FILE);
  });

  it('T1: refuses a wrong body and wrong names', async () => {
    const { post } = await appFor(setup());
    expect((await preview(post, { op: 'add', items: [{ repo: 'ORG/one' }] })).status).toBe(400);
    expect((await preview(post, { op: 'replace', items: [{ repo: 'org/none' }] })).body.error).toContain('org/none');
    expect((await preview(post, { op: 'remove', items: ['org/none'] })).status).toBe(400);
    for (const body of [
      {},
      { op: 'add', items: [] },
      { op: 'add', items: [{ repo: 'a/b' }, { repo: 'A/B' }] },
      { op: 'remove', items: [{ repo: 'a/b' }] },
    ]) {
      expect((await preview(post, body)).status).toBe(400);
    }
  });

  it('leaves an empty list after the removal of all repositories', async () => {
    const { editor } = setup({ text: FILE });
    const edited = await editor.preview({ op: 'remove', items: ['org/one', 'org/two'] });
    expect(edited.text).toContain('repositories: []');
  });

  it('T2: gives the diff, the checks, and a text that saves once', async () => {
    const s = setup();
    const { http, post } = await appFor(s);
    const bad = await preview(post, { op: 'add', items: [{ repo: 'org/three', tokenEnv: 'ONE_TOKEN', label: 5 }] });
    expect(bad.body.errors.map((e) => e.key)).toContain('repositories.2.label');
    const ok = await preview(post, { op: 'add', items: [{ repo: 'org/three', tokenEnv: 'THREE_TOKEN' }] });
    expect(ok.body).toMatchObject({ errors: [], refused: null, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(ok.body.missingEnv).toContain('THREE_TOKEN');
    expect(ok.body.changed).toEqual(['repositories.org/three']);
    expect(ok.body.diff).toContain('+  - repo: org/three');
    const put = (hash: string) =>
      http.inject({ method: 'PUT', url: '/api/settings', payload: { text: ok.body.text, hash } });
    expect((await put(ok.body.hash)).statusCode).toBe(200);
    expect(s.read()).toBe(ok.body.text);
    expect(readdirSync(join(s.dir, 'history'))).toHaveLength(1);
    const again = await put(ok.body.hash);
    expect(again.statusCode).toBe(409);
    expect(s.read()).toBe(ok.body.text);
  });

  it('T3: refuses to remove a repository with live tasks', async () => {
    const s = setup({
      live: [taskRow({ repo: 'org/two', issueKey: '7', issueUrl: 'https://github.com/org/two/issues/7' })],
    });
    const { post } = await appFor(s);
    const r = await preview(post, { op: 'remove', items: ['org/TWO'] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      text: null,
      diff: null,
      refused: { tasks: [{ repo: 'org/two', issueKey: '7', issueUrl: 'https://github.com/org/two/issues/7' }] },
    });
    expect((await preview(post, { op: 'remove', items: ['org/one'] })).body.refused).toBeNull();
  });
});

describe('installations', () => {
  it('T4: lists the repositories that the file does not have', async () => {
    const s = setup();
    const { http } = await appFor(s);
    const get = (q: string) => http.inject({ url: `/api/settings/repositories/installations${q}` });
    expect((await get('')).statusCode).toBe(400);
    expect((await get('?app=none')).statusCode).toBe(404);
    const r = await get('?app=personal');
    expect(r.json()).toEqual({
      app: 'personal',
      installations: [
        {
          id: 9,
          account: 'org',
          settingsUrl: 'https://github.com/settings/installations/9',
          repositories: [{ repo: 'Org/New', private: false }],
        },
      ],
    });
  });

  it('T4: gives 422 for a missing variable and 502 for a GitHub error', async () => {
    const s = setup();
    const { http } = await appFor(s);
    delete (ENV as Record<string, string | undefined>).APP_ID;
    try {
      const r = await http.inject({ url: '/api/settings/repositories/installations?app=personal' });
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ missingEnv: ['APP_ID'] });
    } finally {
      ENV.APP_ID = '12345';
    }
    (s.codeHost as unknown as { listInstallationRepositories: () => Promise<never> }).listInstallationRepositories =
      async () => {
        throw Object.assign(new Error('Bad credentials'), { status: 401 });
      };
    const r = await http.inject({ url: '/api/settings/repositories/installations?app=personal' });
    expect(r.statusCode).toBe(502);
    expect(r.json()).toEqual({ error: 'GitHub answered 401: Bad credentials' });
  });
});

describe('check', () => {
  it('T5: checks an unsaved item and stores nothing', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const r = await post('check', { item: { repo: 'org/new', tokenEnv: 'ONE_TOKEN' } });
    const body = r.json() as CandidateCheckDto;
    expect(body.errors).toEqual([]);
    expect(body.checks.map((c) => [c.id, c.status])).toEqual([
      ['token_valid', 'ok'],
      ['token_access', 'ok'],
      ['label_exists', 'ok'],
      ['config_folder', 'note'],
      ['ci_read', 'ok'],
    ]);
    expect(s.stored).toEqual([]);
    const unset = (await (
      await post('check', { item: { repo: 'org/new', tokenEnv: 'NEW_TOKEN' } })
    ).json()) as CandidateCheckDto;
    expect(unset.missingEnv).toContain('NEW_TOKEN');
    expect(unset.checks[0]).toMatchObject({ id: 'token_valid', status: 'ok' });
  });

  it('T5: gives errors and calls no GitHub for a wrong item', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const r = await post('check', { item: { repo: 'org/new', tokenEnv: 'ONE_TOKEN', environment: 'nope' } });
    const body = r.json() as CandidateCheckDto;
    expect(body.errors.length).toBeGreaterThan(0);
    expect(body.checks).toEqual([]);
    expect(s.calls).toEqual([]);
  });
});

describe('label', () => {
  it('T6: creates the label, then reports an existing one', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const item = { repo: 'org/two', tokenEnv: 'ONE_TOKEN', label: 'go' };
    expect((await post('label', { item })).json()).toEqual({ label: 'go', created: true });
    expect((await post('label', { item })).json()).toEqual({ label: 'go', created: false });
    expect(s.labels).toEqual(['go']);
  });

  it('T6: refuses when github.write is false and for jira', async () => {
    const s = setup({ write: false });
    const { post } = await appFor(s);
    const r = await post('label', { item: { repo: 'org/two', tokenEnv: 'ONE_TOKEN' } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'github.write is false: the factory does not change GitHub.' });
    expect(s.calls).toEqual([]);
    const withJira = setup({
      text: `${FILE}jira: { sites: { x: { url: https://x.atlassian.net, emailEnv: JIRA_EMAIL, tokenEnv: JIRA_TOKEN } } }\n`,
    });
    const on = await appFor(withJira);
    const item = { repo: 'org/j', tokenEnv: 'ONE_TOKEN', authors: 'any', jira: { site: 'x', project: 'P' } };
    const jira = await on.post('label', { item });
    expect(jira.statusCode).toBe(400);
    expect(jira.json()).toEqual({ error: expect.stringContaining('no trigger label') });
    expect(withJira.calls).toEqual([]);
  });
});

describe('export and import', () => {
  it('T7: exports as written, with the comments, and imports it as identical', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const all = (await (await post('export', { mode: 'written' })).json()) as { text: string };
    expect(all.text).toContain('# The first repository.');
    expect(all.text).toContain('# not set');
    expect(all.text.startsWith('repositories:\n')).toBe(true);
    const one = (await (await post('export', { mode: 'written', repos: ['ORG/two'] })).json()) as { text: string };
    expect(one.text).toContain('org/two');
    expect(one.text).not.toContain('org/one');
    expect((await post('export', { mode: 'written', repos: ['org/none'] })).statusCode).toBe(400);
    const rows = (await (await post('import', { text: all.text })).json()) as RepositoryImportDto;
    expect(rows.rows.map((r) => [r.repo, r.state])).toEqual([
      ['org/one', 'identical'],
      ['org/two', 'identical'],
    ]);
    expect(s.read()).toBe(FILE);
  });

  it('T7: exports the resolved items with the defaults', async () => {
    const { post } = await appFor(setup());
    const r = (await (await post('export', { mode: 'resolved', repos: ['org/one'] })).json()) as { text: string };
    expect(r.text).toContain('repo: org/one');
    expect(r.text).toContain('pipelineLimits:');
    expect(r.text).toContain('runsOn:');
  });

  it('T8: gives the state of each imported item', async () => {
    const s = setup();
    const { post } = await appFor(s);
    const text = `repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN, label: changed }
  - { repo: org/fresh, tokenEnv: FRESH_TOKEN }
  - { repo: org/app, app: unknown }
  - { repo: ORG/FRESH, tokenEnv: ONE_TOKEN }
  - { repo: org/runner, tokenEnv: ONE_TOKEN, runsOn: [nobody] }
  - { repo: org/two, tokenEnv: TWO_TOKEN, label: go }
`;
    const rows = ((await (await post('import', { text })).json()) as RepositoryImportDto).rows;
    expect(rows.map((r) => [r.repo, r.state])).toEqual([
      ['org/one', 'changed'],
      ['org/fresh', 'new'],
      ['org/app', 'error'],
      ['ORG/FRESH', 'error'],
      ['org/runner', 'error'],
      ['org/two', 'identical'],
    ]);
    expect(rows[0]?.diff).toContain('-label: factory');
    expect(rows[0]?.diff).toContain('+label: changed');
    expect(rows[1]?.missingEnv).toEqual(['FRESH_TOKEN']);
    expect(rows[2]?.errors?.length).toBeGreaterThan(0);
    expect(rows[4]?.errors?.[0]?.message).toContain('nobody');
    const one = (await (
      await post('import', { text: 'repo: org/solo\ntokenEnv: ONE_TOKEN\n' })
    ).json()) as RepositoryImportDto;
    expect(one.rows.map((r) => r.state)).toEqual(['new']);
    for (const bad of ['a: [', '- x', 'a: 1']) expect((await post('import', { text: bad })).statusCode).toBe(400);
    expect(s.read()).toBe(FILE);
  });
});

describe('secrets', () => {
  it('T10: no answer and no log line has a secret value', async () => {
    const s = setup();
    const { http, post } = await appFor(s);
    const item = { repo: 'org/two', tokenEnv: 'ONE_TOKEN', label: 'go' };
    const answers = [
      await post('preview', { op: 'add', items: [{ repo: 'org/x', tokenEnv: 'ONE_TOKEN' }] }),
      await http.inject({ url: '/api/settings/repositories/installations?app=personal' }),
      await post('check', { item }),
      await post('label', { item }),
      await post('export', { mode: 'resolved' }),
      await post('import', { text: 'repo: org/y\ntokenEnv: ONE_TOKEN\n' }),
    ];
    for (const a of answers) expect(a.body).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
  });
});
