import type { FastifyInstance, FastifyRequest } from 'fastify';
import fastifySecureSession from '@fastify/secure-session';
import type { MeDto } from '@ai-factory/shared';
import type { ApiTokenRepository } from '../db/api-tokens';
import type { Config } from '../config';
import type { ConfigHolder } from '../config-holder';
import { type User, NONE_USER, authMode, can } from '../access/access';
import { type OwnerStores, registerLoginRoutes } from './login';
import { prepareProviders } from './login-providers';
import { isExpired, tokenHash, tokenKey, tokenUserOf } from './token';

declare module 'fastify' {
  interface FastifyRequest {
    tokenUser: User | null;
  }
}

declare module '@fastify/secure-session' {
  interface SessionData {
    login: { providerId: string; verifier: string; state: string; nonce: string; returnTo: string };
    user: User;
  }
}

const SESSION_SECONDS = 12 * 60 * 60;

export function requestUser(req: FastifyRequest): User {
  if (req.tokenUser) return req.tokenUser;
  if (!req.session) return NONE_USER;
  const user = req.session.get('user');
  if (!user) throw Object.assign(new Error('Log in first.'), { statusCode: 401 });
  return user;
}

export function sessionUser(req: FastifyRequest): User {
  if (req.tokenUser) throw Object.assign(new Error('Log in to manage API tokens.'), { statusCode: 401 });
  return requestUser(req);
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

const BEARER = /^Bearer\s+(\S+)\s*$/i;
const SESSION_COOKIE = /(?:^|;\s*)factory_session=/;

const ORIGIN_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function registerOriginHook(app: FastifyInstance, publicUrl: string, tokens: ApiTokenRepository, key: Buffer): void {
  const origin = new URL(publicUrl).origin;
  app.decorateRequest('tokenUser', null);
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/')) return;
    const bearer =
      path === '/api/health' || path.startsWith('/api/auth/') ? null : BEARER.exec(req.headers.authorization ?? '');
    if (bearer) {
      if (SESSION_COOKIE.test(req.headers.cookie ?? '')) {
        return reply.code(400).send({ error: 'Send an API token or a session cookie, not both.' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return reply.code(403).send({ error: 'An API token can only read.' });
      }
      const row = await tokens.findByHash(tokenHash(key, bearer[1] as string));
      if (!row) return reply.code(401).send({ error: 'The API token is unknown or revoked.' });
      if (isExpired(row)) return reply.code(401).send({ error: 'The API token is expired.' });
      await tokens.touch(row.id);
      req.tokenUser = tokenUserOf(row);
      return;
    }
    if (ORIGIN_METHODS.has(req.method) && req.headers.origin !== origin) {
      return reply.code(403).send({ error: 'The Origin of the request is not the public URL of the factory.' });
    }
    if (path === '/api/health' || path.startsWith('/api/auth/')) return;
    if (!req.session.get('user')) return reply.code(401).send({ error: 'Log in first.' });
  });
}

function registerLogout(app: FastifyInstance): void {
  app.post('/api/auth/logout', async (req, reply) => {
    req.session.delete();
    return reply.code(204).send();
  });
}

function registerMe(app: FastifyInstance, holder: ConfigHolder, mode: 'oidc'): void {
  app.get('/api/me', async (req): Promise<MeDto> => {
    const config = holder.current();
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

export async function setupAuth(
  app: FastifyInstance,
  holder: ConfigHolder,
  owners: OwnerStores,
): Promise<Buffer | null> {
  const { tokens } = owners;
  const config = holder.current();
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
        repos: Object.fromEntries(holder.current().repositories.map((r) => [r.repo, 'approver' as const])),
      }),
    );
    return null;
  }

  const targets = await prepareProviders(providers);
  await registerSession(app, config, publicUrl);
  const key = tokenKey(config.sessionKey ?? '');
  registerOriginHook(app, publicUrl, tokens, key);
  registerLoginRoutes(app, owners, targets, publicUrl);
  registerLogout(app);
  registerMe(app, holder, mode);
  return key;
}
