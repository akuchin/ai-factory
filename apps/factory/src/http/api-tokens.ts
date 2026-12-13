import { createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodError } from 'zod';
import type { AdminApiTokenDto, ApiTokenDto, ApiTokenListDto, NewApiTokenDto } from '@ai-factory/shared';
import type { Config } from '../config';
import type { ConfigHolder } from '../config-holder';
import type { ApiTokenRepository, ApiTokenRow } from '../db/api-tokens';
import { type User, can } from './access';
import { CreateApiTokenBody, RegenerateApiTokenBody, UpdateApiTokenBody } from './bodies';
import { AdminTokensQuery, IdParams } from './queries';
import { sessionUser } from './auth';

const PREFIX_LENGTH = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function tokenKey(sessionKeyHex: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(sessionKeyHex, 'hex'), Buffer.alloc(0), 'ai-factory api tokens', 32),
  );
}

export function newTokenValue(): string {
  return `aif_${randomBytes(32).toString('base64url')}`;
}

export function tokenHash(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

export function tokenPrefix(value: string): string {
  return value.slice(0, PREFIX_LENGTH);
}

export function tokenUserOf(row: ApiTokenRow): User {
  return {
    providerId: row.provider_id,
    sub: row.sub,
    name: row.user_name,
    email: null,
    roles: row.roles,
    tokenRepos: row.repos,
  };
}

export const isExpired = (row: Pick<ApiTokenRow, 'expires_at'>) =>
  row.expires_at !== null && row.expires_at.getTime() <= Date.now();

export function toDto(row: ApiTokenRow): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    repos: row.repos,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at?.toISOString() ?? null,
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    expired: isExpired(row),
  };
}

function lifetimeError(days: number | null, choices: { dayChoices: number[]; neverExpires: boolean }): string | null {
  if (days === null) return choices.neverExpires ? null : 'API tokens with no expiry are not permitted.';
  return choices.dayChoices.includes(days)
    ? null
    : `The lifetime must be one of: ${choices.dayChoices.join(', ')} days.`;
}

function checkRepos(user: User, repos: string[], config: Config): { repos: string[] } | { error: string } {
  const unique = [...new Set(repos)];
  const bad = unique.find((r) => !config.repositories.some((c) => c.repo === r) || !can(user, 'view', r, config));
  return bad === undefined ? { repos: unique } : { error: `You cannot select the repository ${bad}.` };
}

interface Deps {
  holder: ConfigHolder;
  tokens: ApiTokenRepository;
  key: Buffer;
  badBody: (reply: FastifyReply, error: ZodError) => FastifyReply;
}

export function registerApiTokenRoutes(app: FastifyInstance, deps: Deps): void {
  const { holder, tokens, key, badBody } = deps;
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'Token not found.' });
  const owner = (user: User) => ({ providerId: user.providerId, sub: user.sub });
  const idOf = (req: FastifyRequest) => {
    const params = IdParams.safeParse(req.params);
    return params.success && UUID.test(params.data.id) ? params.data.id : null;
  };

  app.get('/api/tokens', async (req): Promise<ApiTokenListDto> => {
    const user = sessionUser(req);
    const { dayChoices, maxPerUser, neverExpires } = holder.current().apiTokens;
    const rows = await tokens.listByOwner(owner(user));
    return { tokens: rows.map(toDto), dayChoices, maxPerUser, neverExpires };
  });

  app.post('/api/tokens', async (req, reply) => {
    const user = sessionUser(req);
    const config = holder.current();
    const body = CreateApiTokenBody.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const { name, days } = body.data;
    const lifetime = lifetimeError(days, config.apiTokens);
    if (lifetime !== null) return reply.code(400).send({ error: lifetime });
    const checked = checkRepos(user, body.data.repos, config);
    if ('error' in checked) return reply.code(400).send({ error: checked.error });
    const { repos } = checked;
    if ((await tokens.countByOwner(owner(user))) >= config.apiTokens.maxPerUser) {
      return reply
        .code(409)
        .send({ error: `You have the most API tokens (${config.apiTokens.maxPerUser}). Delete one first.` });
    }
    const value = newTokenValue();
    const row = await tokens.create(randomUUID(), {
      ...owner(user),
      userName: user.name,
      name,
      prefix: tokenPrefix(value),
      secretHash: tokenHash(key, value),
      repos,
      roles: user.roles,
      days,
    });
    const dto: NewApiTokenDto = { ...toDto(row), token: value };
    return reply.code(201).send(dto);
  });

  app.post('/api/tokens/:id/regenerate', async (req, reply) => {
    const user = sessionUser(req);
    const id = idOf(req);
    if (id === null) return notFound(reply);
    const body = RegenerateApiTokenBody.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const config = holder.current();
    const lifetime = lifetimeError(body.data.days, config.apiTokens);
    if (lifetime !== null) return reply.code(400).send({ error: lifetime });
    const checked = checkRepos(user, body.data.repos, config);
    if ('error' in checked) return reply.code(400).send({ error: checked.error });
    const value = newTokenValue();
    const row = await tokens.regenerate(id, owner(user), {
      prefix: tokenPrefix(value),
      secretHash: tokenHash(key, value),
      days: body.data.days,
      repos: checked.repos,
      userName: user.name,
      roles: user.roles,
    });
    if (!row) return notFound(reply);
    const dto: NewApiTokenDto = { ...toDto(row), token: value };
    return dto;
  });

  app.patch('/api/tokens/:id', async (req, reply) => {
    const user = sessionUser(req);
    const id = idOf(req);
    if (id === null) return notFound(reply);
    const body = UpdateApiTokenBody.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const checked = checkRepos(user, body.data.repos, holder.current());
    if ('error' in checked) return reply.code(400).send({ error: checked.error });
    const row = await tokens.update(id, owner(user), {
      name: body.data.name,
      repos: checked.repos,
      userName: user.name,
      roles: user.roles,
    });
    if (!row) return notFound(reply);
    return toDto(row);
  });

  app.delete('/api/tokens/:id', async (req, reply) => {
    const user = sessionUser(req);
    const id = idOf(req);
    if (id === null) return notFound(reply);
    const row = await tokens.get(id);
    const mine = row?.provider_id === user.providerId && row.sub === user.sub;
    if (!row || !(mine || can(user, 'admin', null, holder.current()))) return notFound(reply);
    await tokens.remove(id);
    return reply.code(204).send();
  });

  app.get('/api/admin/tokens', async (req, reply): Promise<AdminApiTokenDto[] | FastifyReply> => {
    const user = sessionUser(req);
    if (!can(user, 'admin', null, holder.current())) {
      return reply.code(403).send({ error: 'Only an admin can list all API tokens.' });
    }
    const query = AdminTokensQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const rows = await tokens.listAll({ user: query.data.user, repo: query.data.repo });
    return rows.map((row) => ({
      ...toDto(row),
      owner: { providerId: row.provider_id, sub: row.sub, name: row.user_name },
    }));
  });
}
