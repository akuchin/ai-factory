import type { FastifyInstance } from 'fastify';
import { agentsOf, SIMULATED_AGENT } from '../../config';
import { requestUser } from '../auth';
import { adminGuard } from '../guards';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'holder' | 'queries' | 'recheckRepositories' | 'visible'>,
): void {
  const { holder, queries, recheckRepositories, visible } = ctx;
  const admin = adminGuard(holder, 'Only an admin can recheck the repositories.');

  app.get('/api/runners', async () => queries.repositories.listRunners());

  app.get('/api/agents', async () => [
    { name: SIMULATED_AGENT, type: SIMULATED_AGENT },
    ...agentsOf(holder.current()).map(({ name, type }) => ({ name, type })),
  ]);

  app.get('/api/repositories', async (req) => queries.repositories.listRepositories(visible(requestUser(req))));

  app.post('/api/repositories/recheck', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    await recheckRepositories();
    return { ok: true };
  });
}
