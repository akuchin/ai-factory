import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { FastifyRequest } from 'fastify';
import type { OAuth2Server } from 'oauth2-mock-server';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@temporalio/client';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { NONE_USER } from '../src/access/access';
import { requestUser } from '../src/http/auth';
import type { SettingsService } from '../src/settings/service';
import { buildHttpApp } from '../src/http/server';
import type { StoredComment } from '../src/db/comments';
import { cookieOf, login, provide, provider, startLogin, startServer } from './helpers/oidc';
import { asStore, commentRow, fakeStore, specVersionRow, taskRow } from './helpers/typed-fakes';
import { fakeWorkflowStarter } from './helpers/workflow-starter';

const KEY = 'ab'.repeat(32);
const PUBLIC = 'http://factory.test';
type App = Awaited<ReturnType<typeof buildHttpApp>>;

function config(over: Partial<Config>): Config {
  return {
    dashboardDir: '/no/such/dir',
    publicUrl: PUBLIC,
    temporal: { uiUrl: 'http://t', namespace: 'default' },
    translation: { languages: [] },
    repositories: [
      { repo: 'a/one', access: { viewers: ['reader'], approvers: ['lead'] } },
      { repo: 'a/two', access: { viewers: [], approvers: ['other'] } },
    ],
    admins: ['root'],
    authProviders: [],
    sessionKey: null,
    ...over,
  } as unknown as Config;
}

const build = (over: Partial<Config>, holder = new ConfigHolder(config(over))) =>
  buildHttpApp({
    holder,
    store: asStore(fakeStore({ tasks: { taskRepos: async () => [], listLiveTasks: async () => [] } })),
    temporal: {} as unknown as Client,
    workflows: fakeWorkflowStarter(),
    recheckRepositories: async () => undefined,
    settings: {} as SettingsService,
    changes: { subscribe: () => () => undefined },
  });

describe('auth', () => {
  let kc: OAuth2Server;
  let a0: OAuth2Server;
  const apps: App[] = [];

  beforeAll(async () => {
    process.env.X = 'secret';
    [kc, a0] = await Promise.all([startServer(), startServer()]);
  });
  afterAll(async () => {
    await Promise.all([kc.stop(), a0.stop()]);
  });
  afterEach(async () => {
    vi.useRealTimers();
    kc.service.removeAllListeners('beforeTokenSigning');
    kc.service.removeAllListeners('beforeUserinfo');
    for (const a of apps.splice(0)) await a.close();
  });

  async function oidcApp(over: Partial<Config> = {}, publicUrl = PUBLIC, holder?: ConfigHolder) {
    const app = await build(
      {
        publicUrl,
        sessionKey: KEY,
        authProviders: [provider('kc', kc.issuer.url as string), provider('auth0', a0.issuer.url as string)],
        ...over,
      },
      holder,
    );
    apps.push(app);
    return app;
  }

  const origin = { origin: PUBLIC };

  const me = (app: App, session: string) => app.inject({ url: '/api/me', cookies: { factory_session: session } });

  it('lists the providers and starts the login with PKCE (R4, R5)', async () => {
    const app = await oidcApp();
    const list = await app.inject({ url: '/api/auth/providers' });
    expect(list.json()).toEqual([
      { id: 'kc', name: 'Provider kc' },
      { id: 'auth0', name: 'Provider auth0' },
    ]);
    const { res, location } = await startLogin(app);
    expect(res.statusCode).toBe(302);
    const u = new URL(location);
    expect(u.origin + u.pathname).toBe(`${String(kc.issuer.url)}/authorize`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    for (const k of ['code_challenge', 'state', 'nonce']) expect(u.searchParams.get(k)).toBeTruthy();
    expect(u.searchParams.get('scope')).toBe('openid profile email');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('redirect_uri')).toBe(`${PUBLIC}/api/auth/callback/kc`);
    expect((await app.inject({ url: '/api/auth/login/nope' })).statusCode).toBe(404);
  });

  it('keeps only a local returnTo (R6)', async () => {
    const app = await oidcApp();
    const cases: [string | undefined, string][] = [
      ['/tasks/7', '/tasks/7'],
      ['//evil.example', '/'],
      ['/\\evil.example', '/'],
      ['https://evil.example', '/'],
      [undefined, '/'],
    ];
    for (const [input, want] of cases) {
      const { cb } = await login(app, 'kc', input);
      expect(cb.statusCode).toBe(302);
      expect(cb.headers.location).toBe(want);
    }
  });

  it('refuses a bad callback with 400 (R7)', async () => {
    const app = await oidcApp();
    const { cookie, location } = await startLogin(app);
    const { code } = await provide(location);
    const bad = await app.inject({
      url: `/api/auth/callback/kc?code=${code}&state=wrong`,
      cookies: { factory_session: cookie?.value ?? '' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/Log in again/);
    expect((await app.inject({ url: `/api/auth/callback/kc?code=${code}&state=x` })).statusCode).toBe(400);

    const second = await startLogin(app, 'kc');
    const other = await app.inject({
      url: '/api/auth/callback/auth0?code=c&state=s',
      cookies: { factory_session: second.cookie?.value ?? '' },
    });
    expect(other.statusCode).toBe(400);
    const denied = await startLogin(app);
    const err = await app.inject({
      url: '/api/auth/callback/kc?error=access_denied',
      cookies: { factory_session: denied.cookie?.value ?? '' },
    });
    expect(err.statusCode).toBe(400);
  });

  it('reads roles from the ID token (R8, R9, R11)', async () => {
    kc.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['lead', 'root-not'];
      token.payload.name = 'Ann';
      token.payload.email = 'ann@example.com';
    });
    const app = await oidcApp();
    const { cb, session } = await login(app, 'kc', '/tasks/7');
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('/tasks/7');
    const res = await me(app, session);
    expect(res.json()).toEqual({
      mode: 'oidc',
      user: { providerId: 'kc', name: 'Ann', email: 'ann@example.com' },
      admin: false,
      repos: { 'a/one': 'approver' },
    });
  });

  it('reads roles from the userinfo reply only (R8)', async () => {
    kc.service.on('beforeUserinfo', (response) => {
      response.body = { sub: 'johndoe', roles: ['reader'], preferred_username: 'jd' };
    });
    const app = await oidcApp();
    const { session } = await login(app);
    const body = (await me(app, session)).json();
    expect(body.user.name).toBe('jd');
    expect(body.repos).toEqual({ 'a/one': 'viewer' });
  });

  it('joins the roles of both places with no duplicates (R8)', async () => {
    kc.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['reader', 'other'];
    });
    kc.service.on('beforeUserinfo', (response) => {
      response.body = { sub: 'johndoe', roles: ['other', 'root'] };
    });
    const app = await oidcApp();
    const { session } = await login(app);
    const body = (await me(app, session)).json();
    expect(body.admin).toBe(true);
    expect(body.repos).toEqual({ 'a/one': 'approver', 'a/two': 'approver' });
  });

  it('answers 502 when the userinfo request fails (R8)', async () => {
    kc.service.on('beforeUserinfo', () => {
      throw new Error('boom');
    });
    const app = await oidcApp();
    const { cb } = await login(app);
    expect(cb.statusCode).toBe(502);
    expect((await me(app, cookieOf(cb)?.value ?? '')).statusCode).toBe(401);
  });

  it('logs in through each of two providers (R9)', async () => {
    const app = await oidcApp();
    for (const id of ['kc', 'auth0']) {
      const { session } = await login(app, id);
      expect((await me(app, session)).json().user.providerId).toBe(id);
    }
  });

  it('logs out, also with no session (R10)', async () => {
    const app = await oidcApp();
    const { session } = await login(app);
    const out = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: origin,
      cookies: { factory_session: session },
    });
    expect(out.statusCode).toBe(204);
    expect((await me(app, cookieOf(out)?.value ?? '')).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: origin })).statusCode).toBe(204);
  });

  it('gives the user of the mode "none" (R11, R19, R20)', async () => {
    const app = await build({});
    apps.push(app);
    expect((await app.inject({ url: '/api/me' })).json()).toEqual({
      mode: 'none',
      user: null,
      admin: true,
      repos: { 'a/one': 'approver', 'a/two': 'approver' },
    });
    expect((await app.inject({ url: '/api/auth/providers' })).json()).toEqual([]);
    expect((await app.inject({ url: '/api/auth/login/kc' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/auth/callback/kc' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/tasks/live' })).statusCode).toBe(200);
    expect(requestUser({} as never)).toBe(NONE_USER);
  });

  it('lists a repository that a reload adds, in the mode "none" (R3)', async () => {
    const holder = new ConfigHolder(config({}));
    const app = await build({}, holder);
    apps.push(app);
    await holder.replace(
      config({ repositories: [{ repo: 'a/three', access: { viewers: [], approvers: [] } }] as never }),
    );
    expect((await app.inject({ url: '/api/me' })).json().repos).toEqual({ 'a/three': 'approver' });
  });

  it('applies a reload of the roles at the next request (R2)', async () => {
    kc.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['lead'];
    });
    const start = config({
      sessionKey: KEY,
      authProviders: [provider('kc', kc.issuer.url as string)],
    });
    const holder = new ConfigHolder(start);
    const app = await oidcApp({}, PUBLIC, holder);
    const { session } = await login(app);
    expect((await me(app, session)).json()).toMatchObject({ admin: false, repos: { 'a/one': 'approver' } });
    await holder.replace({
      ...start,
      repositories: [{ repo: 'a/one', access: { viewers: ['lead'], approvers: [] } }],
    } as unknown as Config);
    expect((await me(app, session)).json()).toMatchObject({ admin: false, repos: { 'a/one': 'viewer' } });
    await holder.replace({ ...start, admins: ['lead'] } as unknown as Config);
    expect((await me(app, session)).json()).toMatchObject({ admin: true });
  });

  it('sets the cookie attributes (R12)', async () => {
    const app = await oidcApp();
    const { res } = await startLogin(app);
    const header = String(res.headers['set-cookie']);
    expect(header).toMatch(/factory_session=/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\//);
    expect(header).not.toMatch(/Secure/);
    const https = await oidcApp({}, 'https://factory.test');
    expect(String((await startLogin(https)).res.headers['set-cookie'])).toMatch(/Secure/);
  });

  it('treats a changed cookie as no session (R12)', async () => {
    const app = await oidcApp();
    const { session } = await login(app);
    const changed = session.slice(0, -4) + (session.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect((await me(app, changed)).statusCode).toBe(401);
    expect((await me(app, session)).statusCode).toBe(200);
  });

  it('ends the session after 12 hours (R13)', async () => {
    const app = await oidcApp();
    const { session } = await login(app);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 3600 * 1000 });
    expect((await me(app, session)).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 2 * 3600 * 1000);
    expect((await me(app, session)).statusCode).toBe(401);
  });

  it('refuses a cookie that is too large (R14)', async () => {
    kc.service.on('beforeUserinfo', (response) => {
      const roles = Array.from({ length: 1000 }, (_, i) => `role-${i}-${'x'.repeat(30)}`);
      response.body = { sub: 'johndoe', roles };
    });
    const app = await oidcApp();
    const { cb } = await login(app);
    expect(cb.statusCode).toBe(400);
    expect(cb.json().error).toMatch(/too many roles/);
    expect(cookieOf(cb)?.value ?? '').toBe('');
    expect((await me(app, cookieOf(cb)?.value ?? '')).statusCode).toBe(401);
  });

  it('checks the Origin and the session (R15 to R18)', async () => {
    const app = await oidcApp();
    expect((await app.inject({ url: '/api/tasks/live' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/tasks/live?x=/api/health' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/providers' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/tasks/7' })).statusCode).not.toBe(401);
    const post = (headers: Record<string, string>, session = '') =>
      app.inject({
        method: 'POST',
        url: '/api/repositories/recheck',
        headers,
        cookies: { factory_session: session },
      });
    expect((await post({ origin: 'http://evil.test' })).statusCode).toBe(403);
    expect((await post({})).statusCode).toBe(403);
    expect((await post(origin)).statusCode).toBe(401);
    kc.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['root'];
    });
    const { session } = await login(app);
    expect((await post({ origin: 'http://evil.test' }, session)).statusCode).toBe(403);
    expect((await post(origin, session)).statusCode).toBe(200);
  });

  it('checks the Origin of PUT and PATCH', async () => {
    const app = await oidcApp();
    const { session } = await login(app);
    for (const method of ['PUT', 'PATCH'] as const) {
      const send = (headers: Record<string, string>) =>
        app.inject({
          method,
          url: '/api/nothing',
          headers,
          cookies: { factory_session: session },
        });
      expect((await send({ origin: 'http://evil.test' })).statusCode).toBe(403);
      expect((await send({})).statusCode).toBe(403);
      expect((await send(origin)).statusCode).not.toBe(403);
    }
  });

  it('gives the session user to requestUser, and refuses a session with no user', async () => {
    kc.service.on('beforeTokenSigning', (token) => {
      token.payload.roles = ['reader'];
    });
    const app = await oidcApp();
    app.get('/api/probe', async (req) => requestUser(req));
    const { session } = await login(app);
    const probe = await app.inject({ url: '/api/probe', cookies: { factory_session: session } });
    expect(probe.json()).toMatchObject({ providerId: 'kc', sub: 'johndoe', roles: ['reader'] });
    const noUser = { tokenUser: null, session: { get: () => undefined } } as unknown as FastifyRequest;
    expect(() => requestUser(noUser)).toThrow(expect.objectContaining({ statusCode: 401 }));
  });

  describe('the user in the approval and in the comments', () => {
    const comments: StoredComment[] = [];
    const signals: unknown[] = [];
    let nextId = 1;

    async function auditApp() {
      comments.length = 0;
      nextId = 1;
      signals.length = 0;
      const store = fakeStore({
        tasks: {
          getTask: async () => taskRow({ id: 1, state: 'spec_review', workflowId: 'wf', repo: 'a/one' }),
          getTaskExtra: async () => ({ pipeline: null, specChanges: 0, withRepos: null, approvedSpec: null }),
        },
        spec: {
          latestSpec: async () => ({ version: 1, content: '## Goal\n\nx\n' }),
          getSpecVersion: async () => specVersionRow({ version: 1, content: '## Goal\n\nx\n' }),
          listSpecVersions: async () => [],
          listProblems: async () => [],
        },
        comments: {
          addComment: async (c) => {
            const row = commentRow({
              id: nextId++,
              author: c.author,
              identity: c.authorProvider ? { providerId: c.authorProvider, sub: c.authorSub ?? '' } : null,
            });
            comments.push(row);
            const { identity: _identity, ...dto } = row;
            return dto;
          },
          commentAuthor: async (_t, id) => {
            const c = comments.find((x) => x.id === id);
            return c ? c.identity : undefined;
          },
          removeOpenComment: async (_t, id) => {
            const i = comments.findIndex((c) => c.id === id);
            if (i >= 0) comments.splice(i, 1);
            return i >= 0;
          },
          listComments: async () => comments,
        },
        prs: { listTaskRepos: async () => [], listPrReviews: async () => [], listPrRounds: async () => [] },
        runs: { listRuns: async () => [], checkpointVersion: async () => 0 },
        stories: { stateLog: async () => new Map() },
      });
      const temporal = {
        workflow: { getHandle: () => ({ signal: async (_n: unknown, arg: unknown) => void signals.push(arg) }) },
      };
      const app = await buildHttpApp({
        holder: new ConfigHolder(
          config({
            publicUrl: PUBLIC,
            sessionKey: KEY,
            authProviders: [provider('kc', kc.issuer.url as string)],
          }),
        ),
        store: asStore(store),
        temporal: temporal as unknown as Client,
        workflows: fakeWorkflowStarter(),
        recheckRepositories: async () => undefined,
        settings: {} as SettingsService,
        changes: { subscribe: () => () => undefined },
      });
      apps.push(app);
      return app;
    }

    async function loginAs(app: App, sub: string, name: string, roles: string[]) {
      kc.service.removeAllListeners('beforeTokenSigning');
      kc.service.removeAllListeners('beforeUserinfo');
      kc.service.on('beforeTokenSigning', (token) => {
        token.payload.sub = sub;
        token.payload.name = name;
        token.payload.roles = roles;
      });
      kc.service.on('beforeUserinfo', (response) => {
        response.body = { sub };
      });
      return (await login(app)).session;
    }

    const send = (app: App, session: string, method: 'POST' | 'DELETE' | 'GET', url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: origin, cookies: { factory_session: session } });

    it('records the user in the signal and the comment, and limits the delete (R5, R9, R10, R11)', async () => {
      const app = await auditApp();
      const anna = await loginAs(app, 'u1', 'Anna Smith', ['reader']);
      const bob = await loginAs(app, 'u2', 'Bob', ['reader']);
      const lead = await loginAs(app, 'u3', 'Lena', ['lead']);

      const added = await send(app, anna, 'POST', '/api/tasks/1/comments', { version: 1, body: 'hi' });
      expect(added.json()).toMatchObject({ author: 'Anna Smith', mine: true });
      expect(added.json()).not.toHaveProperty('identity');
      expect(comments[0]?.identity).toEqual({ providerId: 'kc', sub: 'u1' });

      const mine = (session: string) =>
        send(app, session, 'GET', '/api/tasks/1').then((r) => r.json().comments.map((c: { mine: boolean }) => c.mine));
      expect(await mine(anna)).toEqual([true]);
      expect(await mine(bob)).toEqual([false]);

      const refused = await send(app, bob, 'DELETE', '/api/tasks/1/comments/1');
      expect(refused.statusCode).toBe(403);
      expect(comments).toHaveLength(1);
      expect((await send(app, anna, 'DELETE', '/api/tasks/1/comments/1')).statusCode).toBe(200);
      expect(comments).toHaveLength(0);

      await send(app, anna, 'POST', '/api/tasks/1/comments', { version: 1, body: 'again' });
      expect((await send(app, lead, 'DELETE', '/api/tasks/1/comments/2')).statusCode).toBe(200);
      expect((await send(app, bob, 'DELETE', '/api/tasks/1/comments/9')).statusCode).toBe(409);

      await send(app, lead, 'POST', '/api/tasks/1/spec/approve', { version: 1 });
      expect(signals).toEqual([{ version: 1, user: { providerId: 'kc', sub: 'u3', name: 'Lena' } }]);
    });

    it('lets only an approver remove a comment with no identity (R11)', async () => {
      const app = await auditApp();
      comments.push(commentRow({ id: 1, author: 'factory' }));
      const bob = await loginAs(app, 'u2', 'Bob', ['reader']);
      const lead = await loginAs(app, 'u3', 'Lena', ['lead']);
      expect((await send(app, bob, 'DELETE', '/api/tasks/1/comments/1')).statusCode).toBe(403);
      expect((await send(app, lead, 'DELETE', '/api/tasks/1/comments/1')).statusCode).toBe(200);
    });
  });

  it('stops with the provider id and the issuer when the discovery fails (R2)', async () => {
    await expect(
      build({ sessionKey: KEY, authProviders: [provider('kc', 'http://localhost:1/realms/f')] as never }),
    ).rejects.toThrow(/provider "kc" \(http:\/\/localhost:1\/realms\/f\)/);
  });
});

describe('id-token flow', () => {
  const ISSUER = 'https://kc.vpn.test/realms/f';
  const AUTH = `${ISSUER}/protocol/openid-connect/auth`;
  const apps: App[] = [];
  let dir: string;
  let jwksPath: string;
  let privateKey: CryptoKey;
  const fetchSpy = vi.fn(() => {
    throw new Error('The factory made an HTTP request.');
  });

  const idProvider = (over = {}) => ({
    id: 'kc',
    name: 'Company SSO',
    issuer: ISSUER,
    clientId: 'factory',
    flow: 'id-token' as const,
    authorizationEndpoint: AUTH,
    jwksFile: 'jwks.json',
    rolesClaims: [['resource_access', 'factory', 'roles']],
    ...over,
  });

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    dir = mkdtempSync(join(tmpdir(), 'factory-jwks-'));
    jwksPath = join(dir, 'jwks.json');
    writeFileSync(
      jwksPath,
      JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] }),
    );
    process.env.FACTORY_CONFIG = join(dir, 'factory.yaml');
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.FACTORY_CONFIG;
  });
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
  });

  async function app(over: Partial<Config> = {}) {
    const a = await build({
      sessionKey: KEY,
      authProviders: [idProvider()],
      ...over,
    } as Partial<Config>);
    apps.push(a);
    return a;
  }

  async function start(a: App, returnTo = '/tasks/3') {
    const res = await a.inject({ url: `/api/auth/login/kc?returnTo=${encodeURIComponent(returnTo)}` });
    const u = new URL(res.headers.location as string);
    return {
      res,
      u,
      cookie: cookieOf(res)?.value ?? '',
      state: u.searchParams.get('state') as string,
      nonce: u.searchParams.get('nonce') as string,
    };
  }

  const sign = (claims: Record<string, unknown>, o: { key?: CryptoKey; kid?: string; exp?: string | number } = {}) =>
    new SignJWT({ name: 'Ann', email: 'ann@example.com', resource_access: { factory: { roles: ['lead'] } }, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' })
      .setIssuer((claims.iss as string | undefined) ?? ISSUER)
      .setAudience((claims.aud as string | string[] | undefined) ?? 'factory')
      .setSubject('u1')
      .setIssuedAt()
      .setExpirationTime(o.exp ?? '5m')
      .sign(o.key ?? privateKey);

  const post = (a: App, cookie: string, idToken: string, state: string, headers: Record<string, string> = origin) =>
    a.inject({
      method: 'POST',
      url: '/api/auth/token/kc',
      headers,
      cookies: { factory_session: cookie },
      payload: { idToken, state },
    });
  const origin = { origin: PUBLIC };

  it('starts with no request to the provider and lists it (R7, R9, R18)', async () => {
    const a = await app();
    expect((await a.inject({ url: '/api/auth/providers' })).json()).toEqual([{ id: 'kc', name: 'Company SSO' }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('redirects to the authorization endpoint with the id_token parameters (R10)', async () => {
    const { res, u } = await start(await app());
    expect(res.statusCode).toBe(302);
    expect(u.origin + u.pathname).toBe(AUTH);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: 'id_token',
      response_mode: 'fragment',
      scope: 'openid profile email',
      client_id: 'factory',
      redirect_uri: `${PUBLIC}/api/auth/callback/kc`,
    });
    expect(u.searchParams.get('state')).toBeTruthy();
    expect(u.searchParams.get('nonce')).toBeTruthy();
    expect(u.searchParams.has('code_challenge')).toBe(false);
  });

  it('gives the same static page for each callback request (R11)', async () => {
    const a = await app();
    const one = await a.inject({ url: '/api/auth/callback/kc?x=1' });
    const two = await a.inject({ url: '/api/auth/callback/kc?error=<script>&state=2' });
    expect(one.statusCode).toBe(200);
    expect(one.headers['content-type']).toMatch(/^text\/html/);
    expect(one.headers['cache-control']).toBe('no-store');
    expect(one.body).toBe(two.body);
    expect(one.body).toContain('history.replaceState');
  });

  it('logs in with a correct token (R16, R17)', async () => {
    const a = await app();
    const { cookie, state, nonce } = await start(a);
    const res = await post(a, cookie, await sign({ nonce }), state);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ returnTo: '/tasks/3' });
    const session = cookieOf(res)?.value ?? '';
    const who = (await a.inject({ url: '/api/me', cookies: { factory_session: session } })).json();
    expect(who.user).toEqual({ providerId: 'kc', name: 'Ann', email: 'ann@example.com' });
    expect(who.repos).toEqual({ 'a/one': 'approver' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  const wrong: [string, RegExp, (nonce: string) => Promise<string>, string?][] = [
    [
      'a wrong signature',
      /signature/,
      async (nonce) => sign({ nonce }, { key: (await generateKeyPair('RS256')).privateKey }),
    ],
    ['an unknown kid', /not in the JWKS file/, (nonce) => sign({ nonce }, { kid: 'other' })],
    ['another iss', /not valid: iss/, (nonce) => sign({ nonce, iss: 'https://evil.test' })],
    ['another aud', /not valid: aud/, (nonce) => sign({ nonce, aud: 'other' })],
    ['two aud values and no azp', /not valid: azp/, (nonce) => sign({ nonce, aud: ['factory', 'other'] })],
    ['an expired token', /expired/, (nonce) => sign({ nonce }, { exp: Math.floor(Date.now() / 1000) - 600 })],
    ['a wrong nonce', /not valid: nonce/, () => sign({ nonce: 'wrong' })],
    ['a wrong state', /state/, (nonce) => sign({ nonce }), 'wrong'],
  ];
  it.each(wrong)('refuses %s with 400 and makes no session', async (_name, reason, make, state) => {
    const a = await app();
    const login = await start(a);
    const res = await post(a, login.cookie, await make(login.nonce), state ?? login.state);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(reason);
    const session = cookieOf(res)?.value ?? '';
    expect((await a.inject({ url: '/api/me', cookies: { factory_session: session } })).statusCode).toBe(401);
  });

  it('accepts two aud values with azp (R14)', async () => {
    const a = await app();
    const { cookie, state, nonce } = await start(a);
    const res = await post(a, cookie, await sign({ nonce, aud: ['factory', 'other'], azp: 'factory' }), state);
    expect(res.statusCode).toBe(200);
  });

  it('refuses a POST with no login in the session and a second POST (R13)', async () => {
    const a = await app();
    expect((await post(a, '', await sign({ nonce: 'n' }), 's')).statusCode).toBe(400);
    const { cookie, state, nonce } = await start(a);
    const token = await sign({ nonce });
    const first = await post(a, cookie, token, state);
    expect(first.statusCode).toBe(200);
    const again = await post(a, cookieOf(first)?.value ?? cookie, token, state);
    expect(again.statusCode).toBe(400);
  });

  it('gives 403 for another Origin (R19)', async () => {
    const a = await app();
    const { cookie, state, nonce } = await start(a);
    const res = await post(a, cookie, await sign({ nonce }), state, { origin: 'http://evil.test' });
    expect(res.statusCode).toBe(403);
  });

  it('gives 404 for a code provider and an unknown provider (R12)', async () => {
    const server = await startServer();
    vi.unstubAllGlobals();
    process.env.X = 'secret';
    try {
      const a = await app({
        authProviders: [idProvider(), provider('code', server.issuer.url as string)] as Config['authProviders'],
      });
      for (const id of ['code', 'nope']) {
        const res = await a.inject({
          method: 'POST',
          url: `/api/auth/token/${id}`,
          headers: origin,
          payload: { idToken: 'x', state: 'y' },
        });
        expect(res.statusCode).toBe(404);
      }
    } finally {
      vi.stubGlobal('fetch', fetchSpy);
      await server.stop();
    }
  });

  it('stops the start for a bad JWKS file (R8)', async () => {
    const files: [string, string | null][] = [
      ['missing.json', null],
      ['text.json', 'not json'],
      ['empty.json', '{"keys": []}'],
      ['enc.json', '{"keys": [{"kty": "oct", "use": "enc"}]}'],
    ];
    for (const [name, content] of files) {
      if (content !== null) writeFileSync(join(dir, name), content);
      const err = await app({ authProviders: [idProvider({ jwksFile: name })] as Config['authProviders'] }).catch(
        (e: Error) => e,
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain(`Cannot read the JWKS file of the provider "kc" (${join(dir, name)})`);
    }
  });
});
