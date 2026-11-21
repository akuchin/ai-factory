import type { FastifyInstance } from 'fastify';
import { can } from '../access';
import { requestUser } from '../auth';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: Pick<RouteContext, 'holder' | 'queries' | 'visible'>): void {
  const { holder, queries, visible } = ctx;

  app.get('/api/reports/flow', async (req, reply) => {
    const user = requestUser(req);
    const result = await queries.reports.flowReport(
      { admin: can(user, 'admin', null, holder.current()), canView: visible(user) },
      req.query as { repo?: string; from?: string; to?: string },
    );
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return result.report;
  });
}
