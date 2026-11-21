import type { FastifyInstance } from 'fastify';
import { authEnvNames } from '../../github/auth';
import { RUNNER_OFFLINE_SECONDS } from '../../runner/liveness';
import { runnerMatches } from '../../runner/labels';
import { can } from '../access';
import { requestUser } from '../auth';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, holder, recheckRepositories, visible } = ctx;

  app.get('/api/runners', async () => {
    const configured = holder.current().runners;
    return (await store.listRunners(RUNNER_OFFLINE_SECONDS)).map((r) => ({
      ...r,
      labels: configured.find((c) => c.name === r.name)?.labels ?? [],
    }));
  });

  app.get('/api/repositories', async (req) => {
    const canView = visible(requestUser(req));
    return (await store.listRepositories())
      .filter((r) => canView(r.repo))
      .map((r) => {
        const config = holder.current();
        const auth = config.repositories.find((c) => c.repo === r.repo)?.auth;
        const runsOn = config.repositories.find((c) => c.repo === r.repo)?.runsOn ?? [];
        const runners = config.runners.filter((c) => runnerMatches(c, runsOn)).map((c) => c.name);
        return {
          ...r,
          runsOn,
          runners,
          authPresent: Boolean(auth && authEnvNames(auth).every((name) => process.env[name])),
        };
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
