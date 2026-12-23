import type { FastifyInstance } from 'fastify';
import { can } from '../../access/access';
import { requestUser } from '../auth';
import { badBody } from '../bodies';
import { ReportsQuery } from '../queries';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: Pick<RouteContext, 'holder' | 'queries' | 'visible'>): void {
  const { holder, queries, visible } = ctx;

  app.get('/api/reports/flow', async (req, reply) => {
    const query = ReportsQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const user = requestUser(req);
    const result = await queries.reports.flowReport(
      { admin: can(user, 'admin', null, holder.current()), canView: visible(user) },
      query.data,
    );
    if (!result.ok) return reply.code(400).send({ error: result.error });
    return result.report;
  });
}
