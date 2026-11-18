import { OAuth2Server } from 'oauth2-mock-server';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@temporalio/client';
import type { Config } from '../src/config';
import { NONE_USER } from '../src/http/access';
import { requestUser } from '../src/http/auth';
import { buildHttpApp } from '../src/http/server';
import { asStore, fakeStore } from './helpers/typed-fakes';

const KEY = 'ab'.repeat(32);
const PUBLIC = 'http://factory.test';
type App = Awaited<ReturnType<typeof buildHttpApp>>;

async function startServer(): Promise<OAuth2Server> {
  const s = new OAuth2Server();
  await s.issuer.keys.generate('RS256');
  await s.start(0, '127.0.0.1');
  return s;
}

const provider = (id: string, issuer: string, extra = {}) => ({
  id,
  name: `Provider ${id}`,
  issuer,
  clientId: 'factory',
  clientSecretEnv: 'X',
  rolesClaims: ['roles'],
  ...extra,
});

function config(over: Partial<Config>): Config {
  return {
    dashboardDir: '/no/such/dir',
    publicUrl: PUBLIC,
    temporal: { uiUrl: 'http://t', namespace: 'default' },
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

const build = (over: Partial<Config>) =>
  buildHttpApp({
    config: config(over),
    store: asStore(fakeStore({ listTasks: async () => [] })),
    temporal: {} as unknown as Client,
    recheckRepositories: async () => undefined,
    changes: { subscribe: () => () => undefined },
  });

const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  res.cookies.find((c) => c.name === 'factory_session');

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

  async function oidcApp(over: Partial<Config> = {}, publicUrl = PUBLIC) {
    const app = await build({
      publicUrl,
      sessionKey: KEY,
      authProviders: [provider('kc', kc.issuer.url as string), provider('auth0', a0.issuer.url as string)],
      ...over,
    });
    apps.push(app);
    return app;
  }

  const origin = { origin: PUBLIC };

  async function startLogin(app: App, id = 'kc', returnTo?: string) {
    const q = returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
    const res = await app.inject({ url: `/api/auth/login/${id}${q}` });
    return { res, cookie: cookieOf(res), location: res.headers.location as string };
  }

  async function provide(location: string): Promise<{ code: string; state: string }> {
    const r = await fetch(location, { redirect: 'manual' });
    const url = new URL(r.headers.get('location') as string);
    return { code: url.searchParams.get('code') as string, state: url.searchParams.get('state') as string };
  }

  async function login(app: App, id = 'kc', returnTo?: string) {
    const { cookie, location } = await startLogin(app, id, returnTo);
    const { code, state } = await provide(location);
    const cb = await app.inject({
      url: `/api/auth/callback/${id}?code=${code}&state=${state}`,
      cookies: { factory_session: cookie?.value ?? '' },
    });
    return { cb, session: cookieOf(cb)?.value ?? '', startCookie: cookie, code, state };
  }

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
    expect(u.origin + u.pathname).toBe(String(kc.issuer.url) + '/authorize');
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
    expect(cookieOf(cb)?.value ?? '').not.toContain('user');
    expect((await me(app, '')).statusCode).toBe(401);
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
    expect((await app.inject({ url: '/api/tasks' })).statusCode).toBe(200);
    expect(requestUser({} as never)).toBe(NONE_USER);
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
    // The mock server copies ID token claims into the access token, which would be too large for the userinfo request.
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
    expect((await app.inject({ url: '/api/tasks' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/tasks?x=/api/health' })).statusCode).toBe(401);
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
    const { session } = await login(app);
    expect((await post({ origin: 'http://evil.test' }, session)).statusCode).toBe(403);
    expect((await post(origin, session)).statusCode).toBe(200);
  });

  it('gives the session user to requestUser (R19)', async () => {
    const app = await oidcApp();
    app.get('/api/probe', async (req) => requestUser(req));
    expect((await app.inject({ url: '/api/probe' })).statusCode).toBe(401);
  });

  it('stops with the provider id and the issuer when the discovery fails (R2)', async () => {
    await expect(
      build({ sessionKey: KEY, authProviders: [provider('kc', 'http://localhost:1/realms/f')] as never }),
    ).rejects.toThrow(/provider "kc" \(http:\/\/localhost:1\/realms\/f\)/);
  });
});
