import type { FastifyInstance, FastifyRequest } from 'fastify';
import fastifySecureSession from '@fastify/secure-session';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { type JWTPayload, createLocalJWKSet, errors as joseErrors, jwtVerify } from 'jose';
import * as oidc from 'openid-client';
import type { MeDto } from '@ai-factory/shared';
import type { ApiTokenRepository } from '../db/api-tokens';
import type { ProfileRepository } from '../db/profiles';
import { type Config, configFilePath } from '../config';
import type { ConfigHolder } from '../config-holder';
import { errorMessage } from '../util';
import { type User, NONE_USER, authMode, can, rolesFrom } from './access';
import { badBody } from './bodies';
import { CallbackQuery, ProviderParams, ReturnToQuery } from './queries';
import { isExpired, tokenHash, tokenKey, tokenUserOf } from './api-tokens';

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
const MAX_COOKIE_BYTES = 4000;
const RELOGIN = 'The login failed. Log in again.';

export function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')
    ? value
    : '/';
}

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

interface OwnerStores {
  tokens: ApiTokenRepository;
  profiles: ProfileRepository;
}

type Providers = Config['authProviders'];
type Provider = Providers[number];
type Target =
  | { flow: 'code'; provider: Provider; client: oidc.Configuration }
  | { flow: 'id-token'; provider: Provider & { flow: 'id-token' }; jwks: ReturnType<typeof createLocalJWKSet> };
type Targets = Map<string, Target>;

function readJwks(provider: Provider & { flow: 'id-token' }): ReturnType<typeof createLocalJWKSet> {
  const path = resolve(dirname(configFilePath(process.env)), provider.jwksFile);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const keys = (parsed as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys)) throw new Error('the file has no "keys" array');
    const signing = keys.filter((k: { use?: string } | null) => k?.use !== 'enc');
    if (signing.length === 0) throw new Error('the file has no key for a signature');
    return createLocalJWKSet({ keys: signing });
  } catch (err) {
    throw new Error(`Cannot read the JWKS file of the provider "${provider.id}" (${path}): ${errorMessage(err)}`);
  }
}

async function discover(p: Provider & { flow: 'code' }): Promise<oidc.Configuration> {
  try {
    const issuer = new URL(p.issuer);
    return await oidc.discovery(
      issuer,
      p.clientId,
      process.env[p.clientSecretEnv],
      undefined,
      issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
  } catch (err) {
    throw new Error(`Cannot read the OIDC configuration of the provider "${p.id}" (${p.issuer}): ${errorMessage(err)}`);
  }
}

async function prepareProviders(providers: Providers): Promise<Targets> {
  const targets: Targets = new Map();
  for (const p of providers) {
    targets.set(
      p.id,
      p.flow === 'code'
        ? { flow: 'code', provider: p, client: await discover(p) }
        : { flow: 'id-token', provider: p, jwks: readJwks(p) },
    );
  }
  return targets;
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

function registerLogin(app: FastifyInstance, targets: Targets, publicUrl: string): void {
  app.get('/api/auth/login/:id', async (req, reply) => {
    const params = ProviderParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const query = ReturnToQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const { id } = params.data;
    const target = targets.get(id);
    if (!target) return reply.code(404).send({ error: 'Unknown login provider.' });
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const returnTo = safeReturnTo(query.data.returnTo);
    const redirectUri = `${publicUrl}/api/auth/callback/${id}`;
    if (target.flow === 'id-token') {
      req.session.set('login', { providerId: id, verifier: '', state, nonce, returnTo });
      const url = new URL(target.provider.authorizationEndpoint);
      const params = {
        response_type: 'id_token',
        response_mode: 'fragment',
        scope: 'openid profile email',
        client_id: target.provider.clientId,
        redirect_uri: redirectUri,
        state,
        nonce,
      };
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      return reply.redirect(url.href);
    }
    const verifier = oidc.randomPKCECodeVerifier();
    req.session.set('login', { providerId: id, verifier, state, nonce, returnTo });
    const url = oidc.buildAuthorizationUrl(target.client, {
      response_type: 'code',
      scope: 'openid profile email',
      redirect_uri: redirectUri,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return reply.redirect(url.href);
  });
}

const CALLBACK_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Login</title></head>
<body>
<p id="message">Logging in...</p>
<script>
(function () {
  var message = document.getElementById('message');
  var params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  function fail(reason) {
    message.textContent = reason + ' ';
    var link = document.createElement('a');
    link.href = '/';
    link.textContent = 'Go to the login';
    message.appendChild(link);
  }
  var idToken = params.get('id_token');
  var state = params.get('state');
  if (params.get('error') || !idToken || !state) {
    fail('The login failed' + (params.get('error') ? ': ' + params.get('error') : '.'));
    return;
  }
  fetch(location.pathname.replace('/callback/', '/token/'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: idToken, state: state }),
  })
    .then(function (res) {
      return res.json().then(function (body) { return { ok: res.ok, body: body }; });
    })
    .then(function (r) {
      if (r.ok) location.replace(r.body.returnTo);
      else fail(r.body.error || 'The login failed.');
    })
    .catch(function () { fail('The login failed.'); });
})();
</script>
</body>
</html>
`;

function pickClaim(sources: unknown[], key: string): string | null {
  for (const source of sources) {
    const v = (source as Record<string, unknown> | null)?.[key];
    if (typeof v === 'string' && v !== '') return v;
  }
  return null;
}

async function startSession(
  app: FastifyInstance,
  owners: OwnerStores,
  req: FastifyRequest,
  provider: Provider,
  sub: string,
  sources: unknown[],
): Promise<string | null> {
  const user: User = {
    providerId: provider.id,
    sub,
    name: pickClaim(sources, 'name') ?? pickClaim(sources, 'preferred_username') ?? pickClaim(sources, 'email') ?? sub,
    email: pickClaim(sources, 'email'),
    roles: [...new Set(sources.flatMap((source) => rolesFrom(source, provider.rolesClaims)))],
  };
  req.session.set('user', user);
  if (app.encodeSecureSession(req.session).length > MAX_COOKIE_BYTES) {
    req.session.delete();
    return 'The user has too many roles for the session cookie.';
  }
  const owner = { providerId: user.providerId, sub: user.sub };
  await owners.tokens.updateOwner(owner, user.name, user.roles);
  await owners.profiles.updateOwner(owner, user.name, user.roles);
  return null;
}

function registerCallback(app: FastifyInstance, owners: OwnerStores, targets: Targets, publicUrl: string): void {
  app.get('/api/auth/callback/:id', async (req, reply) => {
    const params = ProviderParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const query = CallbackQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const { id } = params.data;
    const target = targets.get(id);
    if (!target) return reply.code(404).send({ error: 'Unknown login provider.' });
    if (target.flow === 'id-token') {
      return reply.header('Cache-Control', 'no-store').type('text/html').send(CALLBACK_PAGE);
    }
    const login = req.session.get('login');
    req.session.set('login', undefined);
    if (!login || login.providerId !== id || query.data.error) {
      return reply.code(400).send({ error: RELOGIN });
    }
    let grant: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;
    let idClaims: oidc.IDToken | undefined;
    try {
      const current = new URL(
        `${publicUrl}/api/auth/callback/${id}${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`,
      );
      grant = await oidc.authorizationCodeGrant(target.client, current, {
        pkceCodeVerifier: login.verifier,
        expectedState: login.state,
        expectedNonce: login.nonce,
      });
      idClaims = grant.claims();
    } catch {
      return reply.code(400).send({ error: RELOGIN });
    }
    if (!idClaims) return reply.code(400).send({ error: RELOGIN });

    let userinfo: oidc.UserInfoResponse | null = null;
    if (target.client.serverMetadata().userinfo_endpoint) {
      try {
        userinfo = await oidc.fetchUserInfo(target.client, grant.access_token, idClaims.sub);
      } catch (err) {
        return reply.code(502).send({ error: `The provider did not give the user information: ${errorMessage(err)}` });
      }
    }
    const tooBig = await startSession(app, owners, req, target.provider, idClaims.sub, [idClaims, userinfo]);
    if (tooBig) return reply.code(400).send({ error: tooBig });
    return reply.redirect(login.returnTo);
  });
}

const CLOCK_TOLERANCE_SECONDS = 60;

function tokenFailure(err: unknown): string {
  if (err instanceof joseErrors.JWKSNoMatchingKey) {
    return 'The key of the token is not in the JWKS file of the provider. Update the file.';
  }
  if (err instanceof joseErrors.JWTExpired) return 'The ID token is expired. Log in again.';
  if (err instanceof joseErrors.JWSSignatureVerificationFailed) return 'The signature of the ID token is not correct.';
  if (err instanceof joseErrors.JWTClaimValidationFailed) return `The ID token is not valid: ${err.claim}.`;
  return RELOGIN;
}

async function checkIdToken(
  target: Target & { flow: 'id-token' },
  idToken: string,
  login: { state: string; nonce: string },
  state: unknown,
): Promise<JWTPayload> {
  if (state !== login.state) throw new Error('The state of the login is not correct. Log in again.');
  const { payload } = await jwtVerify(idToken, target.jwks, {
    issuer: target.provider.issuer,
    audience: target.provider.clientId,
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    requiredClaims: ['exp', 'iat', 'sub'],
  });
  const now = Math.floor(Date.now() / 1000);
  if ((payload.iat ?? 0) > now + CLOCK_TOLERANCE_SECONDS) {
    throw new joseErrors.JWTClaimValidationFailed('"iat" claim is in the future', payload, 'iat', 'check_failed');
  }
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== target.provider.clientId) {
    throw new joseErrors.JWTClaimValidationFailed('unexpected "azp" claim value', payload, 'azp', 'check_failed');
  }
  if (payload.nonce !== login.nonce) {
    throw new joseErrors.JWTClaimValidationFailed('unexpected "nonce" claim value', payload, 'nonce', 'check_failed');
  }
  return payload;
}

function registerToken(app: FastifyInstance, owners: OwnerStores, targets: Targets): void {
  app.post('/api/auth/token/:id', async (req, reply) => {
    const params = ProviderParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const { id } = params.data;
    const target = targets.get(id);
    if (target?.flow !== 'id-token') return reply.code(404).send({ error: 'Unknown login provider.' });
    const login = req.session.get('login');
    req.session.set('login', undefined);
    if (!login || login.providerId !== id) return reply.code(400).send({ error: RELOGIN });
    const body = (req.body ?? {}) as { idToken?: unknown; state?: unknown };
    if (typeof body.idToken !== 'string') return reply.code(400).send({ error: RELOGIN });
    let claims: JWTPayload;
    try {
      claims = await checkIdToken(target, body.idToken, login, body.state);
    } catch (err) {
      const reason = err instanceof joseErrors.JOSEError ? tokenFailure(err) : errorMessage(err);
      return reply.code(400).send({ error: reason });
    }
    const tooBig = await startSession(app, owners, req, target.provider, claims.sub as string, [claims]);
    if (tooBig) return reply.code(400).send({ error: tooBig });
    return { returnTo: login.returnTo };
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
  registerLogin(app, targets, publicUrl);
  registerCallback(app, owners, targets, publicUrl);
  registerToken(app, owners, targets);
  registerLogout(app);
  registerMe(app, holder, mode);
  return key;
}
