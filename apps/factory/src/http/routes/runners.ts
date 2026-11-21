import type { FastifyInstance } from 'fastify';
import { can } from '../access';
import { requestUser } from '../auth';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'holder' | 'queries' | 'recheckRepositories' | 'visible'>,
): void {
  const { holder, queries, recheckRepositories, visible } = ctx;

  app.get('/api/runners', async () => queries.repositories.listRunners());

  app.get('/api/repositories', async (req) => queries.repositories.listRepositories(visible(requestUser(req))));

  app.post('/api/repositories/recheck', async (req, reply) => {
    if (!can(requestUser(req), 'admin', null, holder.current())) {
      return reply.code(403).send({ error: 'Only an admin can recheck the repositories.' });
    }
    await recheckRepositories();
    return { ok: true };
  });
}
