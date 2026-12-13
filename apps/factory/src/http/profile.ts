import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodError } from 'zod';
import type { ProfileDto } from '@ai-factory/shared';
import type { ConfigHolder } from '../config-holder';
import type { ProfileRepository } from '../db/profiles';
import { type User, can } from './access';
import { ProfileBody, SubscriptionParams } from './bodies';
import { sessionUser } from './auth';
import { checkRepos } from './check-repos';

interface Deps {
  holder: ConfigHolder;
  profiles: ProfileRepository;
  badBody: (reply: FastifyReply, error: ZodError) => FastifyReply;
}

export function registerProfileRoutes(app: FastifyInstance, deps: Deps): void {
  const { holder, profiles, badBody } = deps;
  const owner = (user: User) => ({ providerId: user.providerId, sub: user.sub });

  const dtoOf = async (user: User): Promise<ProfileDto> => {
    const config = holder.current();
    const saved = await profiles.get(owner(user));
    return {
      email: saved?.email ?? null,
      defaultEmail: user.email,
      repos: saved?.repos ?? [],
      viewableRepos: config.repositories.map((r) => r.repo).filter((repo) => can(user, 'view', repo, config)),
      emailEnabled: config.notifications?.email !== undefined,
    };
  };

  app.get('/api/profile', async (req): Promise<ProfileDto> => dtoOf(sessionUser(req)));

  app.put('/api/profile', async (req, reply) => {
    const user = sessionUser(req);
    const body = ProfileBody.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const checked = checkRepos(user, body.data.repos, holder.current());
    if ('error' in checked) return reply.code(400).send({ error: checked.error });
    await profiles.save(owner(user), {
      userName: user.name,
      email: body.data.email,
      roles: user.roles,
      repos: checked.repos,
    });
    return dtoOf(user);
  });

  app.put('/api/profile/subscriptions/:repo', async (req, reply) => {
    const user = sessionUser(req);
    const params = SubscriptionParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const checked = checkRepos(user, [params.data.repo], holder.current());
    if ('error' in checked) return reply.code(400).send({ error: checked.error });
    await profiles.subscribe(owner(user), user.name, user.roles, params.data.repo);
    return dtoOf(user);
  });

  app.delete('/api/profile/subscriptions/:repo', async (req, reply) => {
    const user = sessionUser(req);
    const params = SubscriptionParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    await profiles.unsubscribe(owner(user), params.data.repo);
    return dtoOf(user);
  });
}
