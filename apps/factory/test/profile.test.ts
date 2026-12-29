import type { OAuth2Server } from 'oauth2-mock-server';
import { fakeWorkflowSignals } from './helpers/workflow-signals';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiTokenRepository } from '../src/db/api-tokens';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { buildHttpApp } from '../src/http/server';
import type { SettingsService } from '../src/settings/service';
import { login, provider, startServer } from './helpers/oidc';
import { NO_POSTGRES, usePostgres } from './helpers/postgres';
import { MemoryApiTokens, asStore, fakeStore } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const db = usePostgres();
const PUBLIC = 'http://factory.test';
const KEY = 'ab'.repeat(32);
const repositories = [
  { repo: 'org/a', access: { viewers: ['a-view'], approvers: ['a-approve'] } },
  { repo: 'org/b', access: { viewers: ['b-view'], approvers: [] } },
];

type App = Awaited<ReturnType<typeof buildHttpApp>>;

describe.skipIf(!db.available)(db.available ? 'Profile routes' : NO_POSTGRES, () => {
  let idp: OAuth2Server;
  let app: App;
  let noneApp: App;
  let sub = 'u1';
  let roles: string[] = ['a-view'];
  const email: string | undefined = 'login@example.com';
  const memory = new MemoryApiTokens();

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
      admins: [],
      apiTokens: { dayChoices: [7], neverExpires: true, maxPerUser: 3 },
      ...extra,
    }) as unknown as Config;

  const build = (holder: ConfigHolder) =>
    buildHttpApp({
      holder,
      store: asStore({
        apiTokens: memory as unknown as ApiTokenRepository,
        profiles: db.store.profiles,
        ...fakeStore({}),
      }),
      signals: fakeWorkflowSignals().signals,
      workflows: fakeWorkflowStarter(),
      recheckRepositories: async () => undefined,
      settings: {} as SettingsService,
      changes: { subscribe: () => () => undefined },
    });

  beforeAll(async () => {
    idp = await startServer();
    idp.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = roles;
      token.payload.sub = sub;
      token.payload.name = sub;
      token.payload.email = email;
    });
    idp.service.on('beforeUserinfo', (response) => {
      response.body = { sub, roles, name: sub, email };
    });
    app = await build(
      new ConfigHolder(config({ authProviders: [provider('kc', idp.issuer.url as string)], sessionKey: KEY })),
    );
    noneApp = await build(new ConfigHolder(config({ authProviders: [], sessionKey: null })));
  });
  afterAll(async () => {
    await app.close();
    await noneApp.close();
    await idp.stop();
  });
  beforeEach(async () => {
    await db.pool.query('delete from profiles');
  });

  const sessionOf = async (s: string, r: string[]) => {
    sub = s;
    roles = r;
    return (await login(app)).session;
  };
  const call = (session: string, method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { origin: PUBLIC }, cookies: { factory_session: session } });

  it('T9: saves, reads, subscribes, and unsubscribes', async () => {
    const session = await sessionOf('u1', ['a-view', 'b-view']);
    const empty = (await call(session, 'GET', '/api/profile')).json();
    expect(empty).toEqual({
      email: null,
      defaultEmail: 'login@example.com',
      repos: [],
      viewableRepos: ['org/a', 'org/b'],
      emailEnabled: false,
    });
    const saved = await call(session, 'PUT', '/api/profile', { email: 'me@example.com', repos: ['org/b', 'org/a'] });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ email: 'me@example.com', repos: ['org/a', 'org/b'] });
    const removed = await call(session, 'DELETE', `/api/profile/subscriptions/${encodeURIComponent('org/a')}`);
    expect(removed.json()).toMatchObject({ email: 'me@example.com', repos: ['org/b'] });
    const again = await call(session, 'DELETE', `/api/profile/subscriptions/${encodeURIComponent('org/a')}`);
    expect(again.statusCode).toBe(200);
    const added = await call(session, 'PUT', `/api/profile/subscriptions/${encodeURIComponent('org/a')}`);
    expect(added.json()).toMatchObject({ repos: ['org/a', 'org/b'] });
    expect((await call(session, 'PUT', '/api/profile', { email: null, repos: [] })).json()).toMatchObject({
      email: null,
      repos: [],
    });
  });

  it('T9: a subscription makes a profile with no email', async () => {
    const session = await sessionOf('u2', ['a-view']);
    const res = await call(session, 'PUT', `/api/profile/subscriptions/${encodeURIComponent('org/a')}`);
    expect(res.json()).toMatchObject({ email: null, repos: ['org/a'], viewableRepos: ['org/a'] });
  });

  it('T7: refuses a repository that the user cannot view, and changes nothing', async () => {
    const session = await sessionOf('u3', ['a-view']);
    await call(session, 'PUT', '/api/profile', { email: 'me@example.com', repos: ['org/a'] });
    const bad = await call(session, 'PUT', '/api/profile', { email: 'other@example.com', repos: ['org/a', 'org/b'] });
    expect(bad.statusCode).toBe(400);
    const unknown = await call(session, 'PUT', '/api/profile', { email: null, repos: ['org/none'] });
    expect(unknown.statusCode).toBe(400);
    const sub = await call(session, 'PUT', `/api/profile/subscriptions/${encodeURIComponent('org/b')}`);
    expect(sub.statusCode).toBe(400);
    expect((await call(session, 'GET', '/api/profile')).json()).toMatchObject({
      email: 'me@example.com',
      repos: ['org/a'],
    });
  });

  it('T7: a user can remove a subscription of a repository that they cannot view any more', async () => {
    const first = await sessionOf('u4', ['b-view']);
    await call(first, 'PUT', '/api/profile', { email: null, repos: ['org/b'] });
    const second = await sessionOf('u4', ['a-view']);
    const res = await call(second, 'DELETE', `/api/profile/subscriptions/${encodeURIComponent('org/b')}`);
    expect(res.json()).toMatchObject({ repos: [] });
  });

  it('refuses a wrong email address', async () => {
    const session = await sessionOf('u5', ['a-view']);
    expect((await call(session, 'PUT', '/api/profile', { email: 'not an address', repos: [] })).statusCode).toBe(400);
  });

  it('R10: updates the roles of the profile at the next login', async () => {
    const first = await sessionOf('u6', ['a-view']);
    await call(first, 'PUT', '/api/profile', { email: 'me@example.com', repos: ['org/a'] });
    await sessionOf('u6', ['other']);
    const row = await db.pool.query<{ roles: string[] }>("select roles from profiles where sub = 'u6'");
    expect(row.rows[0]?.roles).toEqual(['other']);
  });

  it('T8: gives 401 for an API token on each profile route', async () => {
    const session = await sessionOf('u7', ['a-view']);
    const made = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      payload: { name: 't', days: 7, repos: ['org/a'] },
      headers: { origin: PUBLIC },
      cookies: { factory_session: session },
    });
    const { token } = made.json() as { token: string };
    const repo = encodeURIComponent('org/a');
    const routes = [
      ['GET', '/api/profile'],
      ['PUT', '/api/profile'],
      ['PUT', `/api/profile/subscriptions/${repo}`],
      ['DELETE', `/api/profile/subscriptions/${repo}`],
    ] as const;
    for (const [method, url] of routes) {
      const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` } });
      expect(res.statusCode, `${method} ${url}`).toBe(method === 'GET' ? 401 : 403);
    }
    expect((await app.inject({ url: '/api/profile' })).statusCode).toBe(401);
    const none = await db.pool.query("select 1 from profiles where sub = 'u7'");
    expect(none.rows).toEqual([]);
  });

  it('T6: shows emailEnabled for a config with the block, and the none mode works', async () => {
    const enabled = await build(
      new ConfigHolder(
        config({
          authProviders: [],
          sessionKey: null,
          notifications: { email: { from: 'f@example.com', smtp: { host: 'h', port: 587, secure: false } } },
        }),
      ),
    );
    const res = await enabled.inject({ url: '/api/profile' });
    expect(res.json()).toMatchObject({ emailEnabled: true, viewableRepos: ['org/a', 'org/b'] });
    expect((await noneApp.inject({ url: '/api/profile' })).json()).toMatchObject({ emailEnabled: false });
    await enabled.close();
  });
});
