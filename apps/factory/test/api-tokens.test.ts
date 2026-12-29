import { createHash } from 'node:crypto';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import type { OAuth2Server } from 'oauth2-mock-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiTokenRepository } from '../src/db/api-tokens';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { can } from '../src/access/access';
import { newTokenValue, tokenHash, tokenKey, tokenPrefix } from '../src/http/token';
import { buildHttpApp } from '../src/http/server';
import type { SettingsService } from '../src/settings/service';
import { login, provider, startServer } from './helpers/oidc';
import { MemoryApiTokens, asStore, fakeStore, repositoryRow, taskRow } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const PUBLIC = 'http://factory.test';
const KEY = 'ab'.repeat(32);
const repositories = [
  { repo: 'org/a', access: { viewers: ['a-view'], approvers: ['a-approve'] } },
  { repo: 'org/b', access: { viewers: ['b-view'], approvers: [] } },
];
const rules = { admins: ['factory-admins'], repositories } as unknown as Pick<Config, 'admins' | 'repositories'>;

describe('token value and hash', () => {
  const key = tokenKey(KEY);

  it('AT1: makes aif_ and 43 base64url characters, with a 12 character prefix', () => {
    const value = newTokenValue();
    expect(value).toMatch(/^aif_[A-Za-z0-9_-]{43}$/);
    expect(tokenPrefix(value)).toBe(value.slice(0, 12));
    expect(newTokenValue()).not.toBe(value);
  });

  it('AT2: gives the same hash for the same key and value, and another hash for another key', () => {
    const value = newTokenValue();
    expect(tokenHash(key, value)).toBe(tokenHash(key, value));
    expect(tokenHash(key, value)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash(tokenKey('cd'.repeat(32)), value)).not.toBe(tokenHash(key, value));
    expect(tokenHash(key, value)).not.toBe(createHash('sha256').update(value).digest('hex'));
  });
});

describe('can() with a token', () => {
  const token = (roles: string[], tokenRepos: string[]) => ({
    providerId: 'kc',
    sub: 's',
    name: 'n',
    email: null,
    roles,
    tokenRepos,
  });

  it('AT3: gives view for a listed repository with a role, and not without a role', () => {
    expect(can(token(['a-view'], ['org/a']), 'view', 'org/a', rules)).toBe(true);
    expect(can(token(['a-approve'], ['org/a']), 'view', 'org/a', rules)).toBe(true);
    expect(can(token([], ['org/a']), 'view', 'org/a', rules)).toBe(false);
  });

  it('AT4: refuses a repository outside the list, a null repository, approve, and admin', () => {
    expect(can(token(['a-view', 'b-view'], ['org/a']), 'view', 'org/b', rules)).toBe(false);
    expect(can(token(['a-view'], ['org/a']), 'view', null, rules)).toBe(false);
    expect(can(token(['a-approve'], ['org/a']), 'approve', 'org/a', rules)).toBe(false);
    expect(can(token(['factory-admins'], ['org/a']), 'approve', 'org/a', rules)).toBe(false);
    expect(can(token(['factory-admins'], ['org/a']), 'admin', null, rules)).toBe(false);
  });

  it('AT5: gives an admin token view of the listed repositories only', () => {
    const admin = token(['factory-admins'], ['org/a']);
    expect(can(admin, 'view', 'org/a', rules)).toBe(true);
    expect(can(admin, 'view', 'org/b', rules)).toBe(false);
  });
});

type App = Awaited<ReturnType<typeof buildHttpApp>>;

describe('API tokens over HTTP', () => {
  let idp: OAuth2Server;
  let app: App;
  let noneApp: App;
  let sub = 'u1';
  let roles: string[] = [];
  let name = 'User';
  const repo = 'org/a';
  const memory = new MemoryApiTokens();
  const tasks = [taskRow({ id: 1, repo: 'org/a' }), taskRow({ id: 2, repo: 'org/b' })];

  let holder: ConfigHolder;
  const config = (extra: object) =>
    ({
      dashboardDir: '/no/such/dir',
      dataDir: '/no/such/dir',
      publicUrl: PUBLIC,
      reports: { defaultFrom: '-30 days' },
      temporal: { uiUrl: 'http://t', namespace: 'default' },
      runners: [],
      translation: { languages: [] },
      repositories,
      admins: ['factory-admins'],
      apiTokens: { dayChoices: [7, 30, 365], neverExpires: true, maxPerUser: 3 },
      ...extra,
    }) as unknown as Config;

  const deps = (holder: ConfigHolder) => ({
    holder,
    store: asStore({
      apiTokens: memory as unknown as ApiTokenRepository,
      ...fakeStore({
        tasks: {
          getTask: async (id) => tasks.find((t) => t.id === id) ?? null,
          listLiveTasks: async (repos) => tasks.filter((t) => repos.includes(t.repo)),
          taskRepos: async () => ['org/a', 'org/b'],
          getTaskExtra: async () => ({ pipeline: null, specChanges: 0, approvedSpec: null }) as never,
        },
        repositories: {
          listRepositories: async () => [repositoryRow({ repo: 'org/a' }), repositoryRow({ repo: 'org/b' })],
        },
        stories: { stateLog: async () => new Map(), listStories: async () => [] },
        prs: { listTaskRepos: async () => [], listPrReviews: async () => [], listPrRounds: async () => [] },
        runs: { listRuns: async () => [], checkpointVersion: async () => 0 },
        spec: { latestSpec: async () => null, listSpecVersions: async () => [], listProblems: async () => [] },
        comments: { listComments: async () => [] },
      }),
    }),
    signals: fakeWorkflowSignals().signals,
    workflows: fakeWorkflowStarter(),
    recheckRepositories: async () => undefined,
    settings: {} as SettingsService,
    changes: { subscribe: () => () => undefined },
  });

  beforeAll(async () => {
    process.env.X = 'secret';
    idp = await startServer();
    idp.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = roles;
      token.payload.sub = sub;
      token.payload.name = name;
    });
    idp.service.on('beforeUserinfo', (response) => {
      response.body = { sub, roles, name };
    });
    holder = new ConfigHolder(config({ authProviders: [provider('kc', idp.issuer.url as string)], sessionKey: KEY }));
    app = await buildHttpApp(deps(holder));
    noneApp = await buildHttpApp(deps(new ConfigHolder(config({ authProviders: [], sessionKey: null }))));
  });
  afterAll(async () => {
    await app.close();
    await noneApp.close();
    await idp.stop();
  });

  const sessionOf = async (s: string, r: string[], n = s) => {
    sub = s;
    roles = r;
    name = n;
    return (await login(app)).session;
  };
  const withSession = (
    session: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => app.inject({ method, url, payload, headers: { origin: PUBLIC }, cookies: { factory_session: session } });
  const withToken = (value: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, headers = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${value}`, ...headers } });
  const make = async (session: string, body: object = {}) =>
    withSession(session, 'POST', '/api/tokens', { name: 'tool', days: 7, repos: [repo], ...body });
  const reposOf = (res: { json: () => unknown }) => (res.json() as { repo: string }[]).map((t) => t.repo);

  it('AT6: makes a token that reads only the selected repository, one time', async () => {
    const session = await sessionOf('u1', ['a-view', 'b-view'], 'Ann');
    const created = await make(session, { repos: ['org/a', 'org/a'] });
    expect(created.statusCode).toBe(201);
    const dto = created.json() as { token: string; id: string; repos: string[]; prefix: string; expired: boolean };
    expect(dto.repos).toEqual(['org/a']);
    expect(dto.token).toMatch(/^aif_/);
    expect(dto.prefix).toBe(dto.token.slice(0, 12));
    expect(dto.expired).toBe(false);
    const stored = JSON.stringify(memory.rows);
    expect(stored).not.toContain(dto.token);
    const list = await withSession(session, 'GET', '/api/tokens');
    expect(JSON.stringify(list.json())).not.toContain(dto.token);
    expect(list.json()).toMatchObject({ dayChoices: [7, 30, 365], maxPerUser: 3, neverExpires: true });
    expect(reposOf(await withToken(dto.token, 'GET', '/api/tasks/live'))).toEqual(['org/a']);
    expect(reposOf(await withToken(dto.token, 'GET', '/api/repositories'))).toEqual(['org/a']);
    expect((await withToken(dto.token, 'GET', '/api/tasks/1')).statusCode).toBe(200);
    expect((await withToken(dto.token, 'GET', '/api/tasks/2')).statusCode).toBe(404);
    expect((await withToken(dto.token, 'GET', '/api/me')).json()).toMatchObject({ admin: false });
  });

  it('AT7: refuses write methods, the settings, and a token with a cookie', async () => {
    const session = await sessionOf('u2', ['factory-admins'], 'Root');
    const { token } = (await make(session)).json() as { token: string };
    const post = await withToken(token, 'POST', '/api/tasks/1/cancel', { origin: PUBLIC });
    expect(post.statusCode).toBe(403);
    expect(post.json().error).toBe('An API token can only read.');
    expect((await withToken(token, 'GET', '/api/settings')).statusCode).toBe(403);
    expect((await withToken(token, 'GET', '/api/me')).json()).toMatchObject({ admin: false });
    const both = await withToken(token, 'GET', '/api/tasks/live', { cookie: `factory_session=${session}` });
    expect(both.statusCode).toBe(400);
    expect(both.json().error).toBe('Send an API token or a session cookie, not both.');
  });

  it('AT8: gives 401 for an unknown token, a plain SHA-256 row, and an expired token', async () => {
    const unknown = await withToken('aif_nothing', 'GET', '/api/tasks/live');
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().error).toBe('The API token is unknown or revoked.');
    const session = await sessionOf('u3', ['a-view']);
    const { token, id } = (await make(session)).json() as { token: string; id: string };
    const row = memory.rows.find((r) => r.id === id);
    if (!row) throw new Error('no row');
    const real = row.secret_hash;
    row.secret_hash = createHash('sha256').update(token).digest('hex');
    expect((await withToken(token, 'GET', '/api/tasks/live')).statusCode).toBe(401);
    row.secret_hash = real;
    row.expires_at = new Date(Date.now() - 1000);
    const expired = await withToken(token, 'GET', '/api/tasks/live');
    expect(expired.statusCode).toBe(401);
    expect(expired.json().error).toBe('The API token is expired.');
    const listed = (await withSession(session, 'GET', '/api/tokens')).json() as { tokens: { expired: boolean }[] };
    expect(listed.tokens[0]?.expired).toBe(true);
  });

  it('marks the token as used at a request', async () => {
    const session = await sessionOf('u4', ['a-view']);
    const { token } = (await make(session)).json() as { token: string };
    const before = memory.touches;
    await withToken(token, 'GET', '/api/tasks/live');
    expect(memory.touches).toBe(before + 1);
  });

  it('AT10: checks the body, the repositories, and the limit', async () => {
    const session = await sessionOf('u5', ['a-view']);
    for (const bad of [
      { name: '  ' },
      { name: 'x'.repeat(101) },
      { days: 5 },
      { repos: [] },
      { repos: ['org/b'] },
      { repos: ['org/none'] },
      { days: 'x' },
    ]) {
      expect((await make(session, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    for (let i = 0; i < 3; i++) expect((await make(session)).statusCode).toBe(201);
    expect((await make(session)).statusCode).toBe(409);
  });

  it('AT11: lists only the tokens of the user', async () => {
    const a = await sessionOf('u6', ['a-view']);
    const b = await sessionOf('u7', ['a-view']);
    await make(a);
    const mine = (await withSession(b, 'GET', '/api/tokens')).json() as { tokens: unknown[] };
    expect(mine.tokens).toEqual([]);
  });

  it('AT12: regenerates for the owner only and stops the old value', async () => {
    const owner = await sessionOf('u8', ['a-view']);
    const other = await sessionOf('u9', ['a-view']);
    const first = (await make(owner)).json() as { token: string; id: string };
    const path = `/api/tokens/${first.id}/regenerate`;
    expect((await withSession(other, 'POST', path, { days: 7, repos: ['org/a'] })).statusCode).toBe(404);
    expect((await withSession(owner, 'POST', path, { days: 5, repos: ['org/a'] })).statusCode).toBe(400);
    const second = await withSession(owner, 'POST', path, { days: 30, repos: ['org/a'] });
    expect(second.statusCode).toBe(200);
    const next = second.json() as { token: string; id: string };
    expect(next.id).toBe(first.id);
    expect(next.token).not.toBe(first.token);
    expect((await withToken(first.token, 'GET', '/api/tasks/live')).statusCode).toBe(401);
    expect((await withToken(next.token, 'GET', '/api/tasks/live')).statusCode).toBe(200);
    expect(
      (await withSession(owner, 'POST', '/api/tokens/not-a-uuid/regenerate', { days: 7, repos: ['org/a'] })).statusCode,
    ).toBe(404);
  });

  it('AT12b: regenerates with new repositories and removes duplicates', async () => {
    const owner = await sessionOf('u8b', ['a-view', 'b-view']);
    const first = (await make(owner)).json() as { token: string; id: string };
    const res = await withSession(owner, 'POST', `/api/tokens/${first.id}/regenerate`, {
      days: 365,
      repos: ['org/b', 'org/a', 'org/b'],
    });
    expect(res.statusCode).toBe(200);
    const next = res.json() as { token: string; repos: string[] };
    expect(next.repos).toEqual(['org/b', 'org/a']);
    const list = (await withSession(owner, 'GET', '/api/tokens')).json() as { tokens: { repos: string[] }[] };
    expect(list.tokens[0]?.repos).toEqual(['org/b', 'org/a']);
    expect((await withToken(first.token, 'GET', '/api/tasks/live')).statusCode).toBe(401);
    expect((await withToken(next.token, 'GET', '/api/tasks/2')).statusCode).toBe(200);
    memory.rows = memory.rows.filter((r) => r.id !== first.id);
  });

  it('AT12c: refuses a bad regeneration and keeps the token', async () => {
    const owner = await sessionOf('u8c', ['a-view']);
    const first = (await make(owner)).json() as { token: string; id: string };
    const before = JSON.stringify(memory.rows.find((r) => r.id === first.id));
    const path = `/api/tokens/${first.id}/regenerate`;
    for (const bad of [
      { days: 7 },
      { days: 7, repos: [] },
      { days: 7, repos: ['org/none'] },
      { days: 7, repos: ['org/b'] },
    ]) {
      expect((await withSession(owner, 'POST', path, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(JSON.stringify(memory.rows.find((r) => r.id === first.id))).toBe(before);
    expect((await withToken(first.token, 'GET', '/api/tasks/live')).statusCode).toBe(200);
  });

  it('AT12d: a token with no expiry', async () => {
    const owner = await sessionOf('u8d', ['a-view']);
    const made = await make(owner, { days: null });
    expect(made.statusCode).toBe(201);
    const dto = made.json() as { token: string; id: string; expiresAt: string | null; expired: boolean };
    expect(dto).toMatchObject({ expiresAt: null, expired: false });
    expect(memory.rows.find((r) => r.id === dto.id)?.expires_at).toBeNull();
    expect((await withToken(dto.token, 'GET', '/api/tasks/live')).statusCode).toBe(200);
    const again = await withSession(owner, 'POST', `/api/tokens/${dto.id}/regenerate`, { days: 7, repos: ['org/a'] });
    expect((again.json() as { expiresAt: string | null }).expiresAt).not.toBeNull();
    const never = await withSession(owner, 'POST', `/api/tokens/${dto.id}/regenerate`, {
      days: null,
      repos: ['org/a'],
    });
    expect(never.json()).toMatchObject({ expiresAt: null, expired: false });
  });

  it('AT12e: refuses no expiry when neverExpires is false', async () => {
    const settings = holder.current().apiTokens;
    settings.neverExpires = false;
    try {
      const owner = await sessionOf('u8e', ['a-view']);
      const normal = (await make(owner)).json() as { id: string };
      const call = (url: string, payload: object) => withSession(owner, 'POST', url, payload);
      const created = await call('/api/tokens', { name: 'x', days: null, repos: ['org/a'] });
      expect(created.statusCode).toBe(400);
      expect(created.json().error).toMatch(/no expiry/);
      const regenerated = await call(`/api/tokens/${normal.id}/regenerate`, { days: null, repos: ['org/a'] });
      expect(regenerated.statusCode).toBe(400);
    } finally {
      settings.neverExpires = true;
    }
  });

  it('AT13: deletes by the owner and by an admin, not by another user', async () => {
    const owner = await sessionOf('u10', ['a-view']);
    const other = await sessionOf('u11', ['a-view']);
    const admin = await sessionOf('u12', ['factory-admins']);
    const made: { id: string; token: string }[] = [];
    for (let i = 0; i < 2; i++) made.push((await make(owner)).json() as { id: string; token: string });
    const ids = made.map((t) => t.id);
    const statusOf = async (i: number) => (await withToken(made[i]!.token, 'GET', '/api/tasks/live')).statusCode;
    expect((await withSession(other, 'DELETE', `/api/tokens/${ids[0]}`)).statusCode).toBe(404);
    expect(await statusOf(0)).toBe(200);
    expect((await withSession(owner, 'DELETE', `/api/tokens/${ids[0]}`)).statusCode).toBe(204);
    expect(await statusOf(0)).toBe(401);
    expect((await withSession(admin, 'DELETE', `/api/tokens/${ids[1]}`)).statusCode).toBe(204);
    expect((await withSession(admin, 'DELETE', `/api/tokens/${ids[1]}`)).statusCode).toBe(404);
    expect(await statusOf(1)).toBe(401);
  });

  it('refuses a repeated query value with 400 (R11, R12)', async () => {
    const admin = await sessionOf('u15', ['factory-admins'], 'Root');
    const uuid = '123e4567-e89b-42d3-a456-426614174000';
    for (const url of [
      '/api/admin/tokens?user=a&user=b',
      '/api/reports/flow?from=2020-01-01&from=2020-02-01',
      `/api/runs/${uuid}/events?after=1&after=2`,
      '/api/tasks/1/spec/1/translation?lang=de&lang=fr',
    ]) {
      const res = await withSession(admin, 'GET', url);
      expect([url, res.statusCode]).toEqual([url, 400]);
      expect(res.json().error).toMatch(/^Wrong request body/);
    }
  });

  it('AT14: gives the admin list with filters, and 403 to others', async () => {
    const user = await sessionOf('u13', ['a-view'], 'Zed_100%');
    const admin = await sessionOf('u14', ['factory-admins'], 'Root');
    await make(user);
    expect((await withSession(user, 'GET', '/api/admin/tokens')).statusCode).toBe(403);
    const all = (await withSession(admin, 'GET', '/api/admin/tokens')).json() as { owner: { sub: string } }[];
    expect(all.length).toBeGreaterThan(1);
    const named = (await withSession(admin, 'GET', '/api/admin/tokens?user=ZED_')).json() as {
      owner: { sub: string };
    }[];
    expect(named.map((t) => t.owner.sub)).toEqual(['u13']);
    const byRepo = (await withSession(admin, 'GET', '/api/admin/tokens?repo=org/b')).json() as unknown[];
    expect(byRepo).toEqual([]);
  });

  it('AT15: gives 401 for a token request to the token routes', async () => {
    const session = await sessionOf('u15', ['a-view']);
    const { token } = (await make(session)).json() as { token: string };
    const res = await withToken(token, 'GET', '/api/tokens');
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('Log in to manage API tokens.');
    expect((await app.inject({ url: '/api/tokens' })).statusCode).toBe(401);
  });

  it('AT16: updates the roles of the tokens at the next login', async () => {
    const first = await sessionOf('u16', ['a-view', 'b-view']);
    const { token } = (await make(first, { repos: ['org/a', 'org/b'] })).json() as { token: string };
    expect((await withToken(token, 'GET', '/api/tasks/2')).statusCode).toBe(200);
    await sessionOf('u16', ['a-view']);
    expect((await withToken(token, 'GET', '/api/tasks/2')).statusCode).toBe(404);
    expect((await withToken(token, 'GET', '/api/tasks/1')).statusCode).toBe(200);
  });

  it('AT12j: edits the name and the repositories and keeps the value and the expiry', async () => {
    const owner = await sessionOf('u8e', ['a-view', 'b-view']);
    const first = (await make(owner)).json() as {
      token: string;
      id: string;
      prefix: string;
    };
    const before = { ...memory.rows.find((r) => r.id === first.id) };
    const res = await withSession(owner, 'PATCH', `/api/tokens/${first.id}`, {
      name: ' x ',
      repos: ['org/b', 'org/b'],
    });
    expect(res.statusCode).toBe(200);
    const dto = res.json() as Record<string, unknown>;
    expect(dto).toMatchObject({
      name: 'x',
      repos: ['org/b'],
      prefix: first.prefix,
    });
    expect(dto).not.toHaveProperty('token');
    const after = memory.rows.find((r) => r.id === first.id);
    expect(after).toMatchObject({
      secret_hash: before.secret_hash,
      created_at: before.created_at,
      expires_at: before.expires_at,
      last_used_at: before.last_used_at,
    });
    expect((await withToken(first.token, 'GET', '/api/tasks/2')).statusCode).toBe(200);
    expect((await withToken(first.token, 'GET', '/api/tasks/1')).statusCode).toBe(404);
  });

  it('AT12k: refuses a bad edit and keeps the token', async () => {
    const owner = await sessionOf('u8f', ['a-view']);
    const first = (await make(owner)).json() as { token: string; id: string };
    const before = JSON.stringify(memory.rows.find((r) => r.id === first.id));
    for (const bad of [
      { name: 'x' },
      { name: '', repos: ['org/a'] },
      { name: 'x', repos: [] },
      { name: 'x', repos: ['org/none'] },
      { name: 'x', repos: ['org/b'] },
    ]) {
      const res = await withSession(owner, 'PATCH', `/api/tokens/${first.id}`, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(JSON.stringify(memory.rows.find((r) => r.id === first.id))).toBe(before);
    expect((await withToken(first.token, 'GET', '/api/tasks/1')).statusCode).toBe(200);
  });

  it('AT12l: edits only the token of the session user', async () => {
    const owner = await sessionOf('u8g', ['a-view']);
    const other = await sessionOf('u8h', ['a-view']);
    const admin = await sessionOf('u8i', ['factory-admins', 'a-view']);
    const first = (await make(owner)).json() as { id: string };
    const before = JSON.stringify(memory.rows.find((r) => r.id === first.id));
    const body = { name: 'x', repos: ['org/a'] };
    const unknown = '00000000-0000-4000-8000-000000000000';
    for (const [session, id] of [
      [other, first.id],
      [admin, first.id],
      [owner, 'not-a-uuid'],
      [owner, unknown],
    ] as const) {
      expect((await withSession(session, 'PATCH', `/api/tokens/${id}`, body)).statusCode).toBe(404);
    }
    expect(JSON.stringify(memory.rows.find((r) => r.id === first.id))).toBe(before);
  });

  it('AT12m: refuses an edit with an API token', async () => {
    const owner = await sessionOf('u8j', ['a-view']);
    const first = (await make(owner)).json() as { token: string; id: string };
    const before = JSON.stringify(memory.rows.find((r) => r.id === first.id));
    const res = await withToken(first.token, 'PATCH', `/api/tokens/${first.id}`);
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(memory.rows.find((r) => r.id === first.id))).toBe(before);
  });

  it('AT12n: an edit writes the roles of the session user', async () => {
    const first = await sessionOf('u8k', ['a-view', 'b-view']);
    const id = ((await make(first)).json() as { id: string }).id;
    const again = await sessionOf('u8k', ['a-view']);
    expect(
      (
        await withSession(again, 'PATCH', `/api/tokens/${id}`, {
          name: 'n',
          repos: ['org/a'],
        })
      ).statusCode,
    ).toBe(200);
    expect(memory.rows.find((r) => r.id === id)?.roles).toEqual(['a-view']);
  });

  it('AT17: has no token routes and ignores the header in the none mode', async () => {
    for (const url of ['/api/tokens', '/api/admin/tokens']) {
      expect((await noneApp.inject({ url })).statusCode).toBe(404);
    }
    expect((await noneApp.inject({ method: 'PATCH', url: '/api/tokens/x', payload: {} })).statusCode).toBe(404);
    const res = await noneApp.inject({ url: '/api/tasks/live', headers: { authorization: 'Bearer aif_x' } });
    expect(res.statusCode).toBe(200);
  });
});
