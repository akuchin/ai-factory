import { OAuth2Server } from 'oauth2-mock-server';
import type { buildHttpApp } from '../../src/http/server';

type App = Awaited<ReturnType<typeof buildHttpApp>>;

export async function startServer(): Promise<OAuth2Server> {
  const s = new OAuth2Server();
  await s.issuer.keys.generate('RS256');
  await s.start(0, '127.0.0.1');
  return s;
}

export const provider = (id: string, issuer: string, extra = {}) => ({
  id,
  name: `Provider ${id}`,
  issuer,
  clientId: 'factory',
  flow: 'code' as const,
  clientSecretEnv: 'X',
  rolesClaims: ['roles'],
  ...extra,
});

export const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  res.cookies.find((c) => c.name === 'factory_session');

export async function startLogin(app: App, id = 'kc', returnTo?: string) {
  const q = returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
  const res = await app.inject({ url: `/api/auth/login/${id}${q}` });
  return { res, cookie: cookieOf(res), location: res.headers.location as string };
}

export async function provide(location: string): Promise<{ code: string; state: string }> {
  const r = await fetch(location, { redirect: 'manual' });
  const url = new URL(r.headers.get('location') as string);
  return { code: url.searchParams.get('code') as string, state: url.searchParams.get('state') as string };
}

export async function login(app: App, id = 'kc', returnTo?: string) {
  const { cookie, location } = await startLogin(app, id, returnTo);
  const { code, state } = await provide(location);
  const cb = await app.inject({
    url: `/api/auth/callback/${id}?code=${code}&state=${state}`,
    cookies: { factory_session: cookie?.value ?? '' },
  });
  return { cb, session: cookieOf(cb)?.value ?? '', startCookie: cookie, code, state };
}
