import { findRepo } from '../../config/select';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badBody } from '../bodies';
import { BootstrapParams } from '../queries';
import type { EnvironmentCheckCommands } from '../../commands/environment-check-commands';
import type { ConfigHolder } from '../../config-holder';
import type { Store } from '../../db/store';
import { can } from '../../access/access';
import { requestUser } from '../auth';
import { adminGuard } from '../guards';
import { sendResult } from './context';

const Body = z.object({ branch: z.enum(['default', 'bootstrap']).default('default') }).strict();

export function register(
  app: FastifyInstance,
  deps: {
    holder: ConfigHolder;
    store: {
      environmentChecks: Pick<Store['environmentChecks'], 'getEnvironmentCheck'>;
    };
    environmentChecks: EnvironmentCheckCommands;
  },
): void {
  const { holder, store, environmentChecks } = deps;
  const admin = adminGuard(holder, 'Only an admin can check the environment.');
  const url = '/api/repositories/:owner/:name/environment-check';

  app.post(url, async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const config = holder.current();
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const body = Body.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const name = `${params.data.owner}/${params.data.name}`;
    const repo = findRepo(config, name);
    if (!repo) return reply.code(404).send({ error: 'Repository not found.' });
    const started = await environmentChecks.start(repo, body.data.branch);
    return started.ok ? reply.code(202).send(started.report) : sendResult(reply, started);
  });

  app.get(url, async (req, reply) => {
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const name = `${params.data.owner}/${params.data.name}`;
    const config = holder.current();
    if (!can(requestUser(req), 'view', name, config) || !findRepo(config, name)) {
      return reply.code(404).send({ error: 'Repository not found.' });
    }
    return (await store.environmentChecks.getEnvironmentCheck(name)) ?? null;
  });
}
