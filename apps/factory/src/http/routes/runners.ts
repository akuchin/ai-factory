import type { FastifyInstance } from 'fastify';
import { authEnvNames } from '../../github/auth';
import { can } from '../access';
import { requestUser } from '../auth';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, holder, recheckRepositories, visible } = ctx;

  app.get('/api/runners', async () => store.listRunners(30));

  app.get('/api/repositories', async (req) => {
    const canView = visible(requestUser(req));
    return (await store.listRepositories())
      .filter((r) => canView(r.repo))
      .map((r) => {
        const auth = holder.current().repositories.find((c) => c.repo === r.repo)?.auth;
        return { ...r, authPresent: Boolean(auth && authEnvNames(auth).every((name) => process.env[name])) };
      });
  });

  app.post('/api/repositories/recheck', async (req, reply) => {
    if (!can(requestUser(req), 'admin', null, holder.current())) {
      return reply.code(403).send({ error: 'Only an admin can recheck the repositories.' });
    }
    await recheckRepositories();
    return { ok: true };
  });
}
