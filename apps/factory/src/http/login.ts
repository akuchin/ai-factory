import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type JWTPayload, errors as joseErrors, jwtVerify } from 'jose';
import * as oidc from 'openid-client';
import type { z } from 'zod';
import { type User, rolesFrom } from '../access/access';
import type { ApiTokenRepository } from '../db/api-tokens';
import type { ProfileRepository } from '../db/profiles';
import { readTemplate } from '../templates';
import { errorMessage } from '../util';
import { badBody } from './bodies';
import type { Provider, Target, Targets } from './login-providers';
import { CallbackQuery, ProviderParams, ReturnToQuery } from './queries';

const MAX_COOKIE_BYTES = 4000;
const RELOGIN = 'The login failed. Log in again.';

export interface OwnerStores {
  tokens: ApiTokenRepository;
  profiles: ProfileRepository;
}

function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')
    ? value
    : '/';
}

function loginRequest<Q extends z.ZodType>(
  targets: Targets,
  querySchema: Q,
  req: FastifyRequest,
  reply: FastifyReply,
): { id: string; target: Target; query: z.infer<Q> } | null {
  const params = ProviderParams.safeParse(req.params);
  if (!params.success) {
    badBody(reply, params.error);
    return null;
  }
  const query = querySchema.safeParse(req.query);
  if (!query.success) {
    badBody(reply, query.error);
    return null;
  }
  const { id } = params.data;
  const target = targets.get(id);
  if (!target) {
    void reply.code(404).send({ error: 'Unknown login provider.' });
    return null;
  }
  return { id, target, query: query.data };
}

function registerLogin(app: FastifyInstance, targets: Targets, publicUrl: string): void {
  app.get('/api/auth/login/:id', async (req, reply) => {
    const request = loginRequest(targets, ReturnToQuery, req, reply);
    if (!request) return reply;
    const { id, target, query } = request;
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const returnTo = safeReturnTo(query.returnTo);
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

const CALLBACK_PAGE = readTemplate('login-callback.html');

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
    const request = loginRequest(targets, CallbackQuery, req, reply);
    if (!request) return reply;
    const { id, target, query } = request;
    if (target.flow === 'id-token') {
      return reply.header('Cache-Control', 'no-store').type('text/html').send(CALLBACK_PAGE);
    }
    const login = req.session.get('login');
    req.session.set('login', undefined);
    if (!login || login.providerId !== id || query.error) {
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

export function registerLoginRoutes(
  app: FastifyInstance,
  owners: OwnerStores,
  targets: Targets,
  publicUrl: string,
): void {
  registerLogin(app, targets, publicUrl);
  registerCallback(app, owners, targets, publicUrl);
  registerToken(app, owners, targets);
}
