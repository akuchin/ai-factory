import type { FastifyInstance, FastifyRequest } from 'fastify';
import fastifySecureSession from '@fastify/secure-session';
import * as oidc from 'openid-client';
import type { MeDto } from '@ai-factory/shared';
import type { Config } from '../config';
import { errorMessage } from '../util';
import { type User, NONE_USER, authMode, can, rolesFrom } from './access';

declare module '@fastify/secure-session' {
  interface SessionData {
    login: { providerId: string; verifier: string; state: string; nonce: string; returnTo: string };
    user: User;
  }
}

const SESSION_SECONDS = 12 * 60 * 60;
// Browsers drop a cookie larger than about 4096 bytes.
const MAX_COOKIE_BYTES = 4000;
const RELOGIN = 'The login failed. Log in again.';

export function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')
    ? value
    : '/';
}

export function requestUser(req: FastifyRequest): User {
  // Only the mode "oidc" registers the session plugin.
  if (!req.session) return NONE_USER;
  const user = req.session.get('user');
  if (!user) throw Object.assign(new Error('Log in first.'), { statusCode: 401 });
  return user;
}

type Providers = Config['authProviders'];
type Clients = Map<string, oidc.Configuration>;

async function discoverClients(providers: Providers): Promise<Clients> {
  const clients = new Map<string, oidc.Configuration>();
  for (const p of providers) {
    try {
      const issuer = new URL(p.issuer);
      clients.set(
        p.id,
        await oidc.discovery(
          issuer,
          p.clientId,
          process.env[p.clientSecretEnv],
          undefined,
          issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined,
        ),
      );
    } catch (err) {
      throw new Error(
        `Cannot read the OIDC configuration of the provider "${p.id}" (${p.issuer}): ${errorMessage(err)}`,
      );
    }
  }
  return clients;
}

async function registerSession(app: FastifyInstance, config: Config, publicUrl: string): Promise<void> {
  await app.register(fastifySecureSession, {
    key: Buffer.from(config.sessionKey ?? '', 'hex'),
    cookieName: 'factory_session',
    expiry: SESSION_SECONDS,
    cookie: {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: publicUrl.startsWith('https:'),
      maxAge: SESSION_SECONDS,
    },
  });
}

function registerOriginHook(app: FastifyInstance, publicUrl: string): void {
  const origin = new URL(publicUrl).origin;
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/')) return;
    if ((req.method === 'POST' || req.method === 'DELETE') && req.headers.origin !== origin) {
      return reply.code(403).send({ error: 'The Origin of the request is not the public URL of the factory.' });
    }
    if (path === '/api/health' || path.startsWith('/api/auth/')) return;
    if (!req.session.get('user')) return reply.code(401).send({ error: 'Log in first.' });
  });
}

function registerLogin(app: FastifyInstance, clients: Clients, publicUrl: string): void {
  app.get('/api/auth/login/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const client = clients.get(id);
    if (!client) return reply.code(404).send({ error: 'Unknown login provider.' });
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const returnTo = safeReturnTo((req.query as { returnTo?: string }).returnTo);
    req.session.set('login', { providerId: id, verifier, state, nonce, returnTo });
    const url = oidc.buildAuthorizationUrl(client, {
      response_type: 'code',
      scope: 'openid profile email',
      redirect_uri: `${publicUrl}/api/auth/callback/${id}`,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return reply.redirect(url.href);
  });
}

function registerCallback(app: FastifyInstance, clients: Clients, providers: Providers, publicUrl: string): void {
  app.get('/api/auth/callback/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const client = clients.get(id);
    const provider = providers.find((p) => p.id === id);
    const login = req.session.get('login');
    req.session.set('login', undefined);
    if (!client || !provider) return reply.code(404).send({ error: 'Unknown login provider.' });
    if (!login || login.providerId !== id || (req.query as { error?: string }).error) {
      return reply.code(400).send({ error: RELOGIN });
    }
    let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;
    let idClaims: oidc.IDToken | undefined;
    try {
      // The factory can stand behind a proxy, so the URL comes from publicUrl and not from the Host header.
      const current = new URL(
        `${publicUrl}/api/auth/callback/${id}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`,
      );
      tokens = await oidc.authorizationCodeGrant(client, current, {
        pkceCodeVerifier: login.verifier,
        expectedState: login.state,
        expectedNonce: login.nonce,
      });
      idClaims = tokens.claims();
    } catch {
      return reply.code(400).send({ error: RELOGIN });
    }
    if (!idClaims) return reply.code(400).send({ error: RELOGIN });

    let userinfo: oidc.UserInfoResponse | null = null;
    if (client.serverMetadata().userinfo_endpoint) {
      try {
        userinfo = await oidc.fetchUserInfo(client, tokens.access_token, idClaims.sub);
      } catch (err) {
        return reply.code(502).send({ error: `The provider did not give the user information: ${errorMessage(err)}` });
      }
    }
    const pick = (key: string): string | null => {
      for (const source of [idClaims, userinfo]) {
        const v = (source as Record<string, unknown> | null)?.[key];
        if (typeof v === 'string' && v !== '') return v;
      }
      return null;
    };
    const user: User = {
      providerId: id,
      sub: idClaims.sub,
      name: pick('name') ?? pick('preferred_username') ?? pick('email') ?? idClaims.sub,
      email: pick('email'),
      roles: [...new Set([...rolesFrom(idClaims, provider.rolesClaims), ...rolesFrom(userinfo, provider.rolesClaims)])],
    };
    req.session.set('user', user);
    if (app.encodeSecureSession(req.session).length > MAX_COOKIE_BYTES) {
      req.session.delete();
      return reply.code(400).send({ error: 'The user has too many roles for the session cookie.' });
    }
    return reply.redirect(login.returnTo);
  });
}

function registerLogout(app: FastifyInstance): void {
  app.post('/api/auth/logout', async (req, reply) => {
    req.session.delete();
    return reply.code(204).send();
  });
}

function registerMe(app: FastifyInstance, config: Config, mode: 'oidc'): void {
  app.get('/api/me', async (req): Promise<MeDto> => {
    const user = requestUser(req);
    const repos: MeDto['repos'] = {};
    for (const r of config.repositories) {
      if (can(user, 'approve', r.repo, config)) repos[r.repo] = 'approver';
      else if (can(user, 'view', r.repo, config)) repos[r.repo] = 'viewer';
    }
    return {
      mode,
      user: { providerId: user.providerId, name: user.name, email: user.email },
      admin: can(user, 'admin', null, config),
      repos,
    };
  });
}

export async function setupAuth(app: FastifyInstance, config: Config): Promise<void> {
  // Some test configs have no authProviders.
  const providers = config.authProviders ?? [];
  const mode = authMode({ authProviders: providers });
  const publicUrl = config.publicUrl.replace(/\/+$/, '');

  app.get('/api/auth/providers', async () => providers.map((p) => ({ id: p.id, name: p.name })));

  if (mode === 'none') {
    app.get(
      '/api/me',
      async (): Promise<MeDto> => ({
        mode,
        user: null,
        admin: true,
        repos: Object.fromEntries(config.repositories.map((r) => [r.repo, 'approver' as const])),
      }),
    );
    return;
  }

  const clients = await discoverClients(providers);
  await registerSession(app, config, publicUrl);
  registerOriginHook(app, publicUrl);
  registerLogin(app, clients, publicUrl);
  registerCallback(app, clients, providers, publicUrl);
  registerLogout(app);
  registerMe(app, config, mode);
}
