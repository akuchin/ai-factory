import type { FastifyInstance } from 'fastify';
import { parsePeriod } from '@ai-factory/shared';
import { can } from '../access';
import { requestUser } from '../auth';
import { buildFlowReport } from '../../reports/flow';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, holder, visible } = ctx;

  /**
   * No repo: all repositories.
   * from and to: a date, an ISO time, or a time before now, for example "-14 days".
   * The default period is the last 30 days.
   */
  app.get('/api/reports/flow', async (req, reply) => {
    const q = req.query as { repo?: string; from?: string; to?: string };
    const user = requestUser(req);
    const repo = q.repo ? q.repo : null;
    // A hidden repository gives the same error as an unknown one.
    if (
      repo &&
      (!holder.current().repositories.some((r) => r.repo === repo) || !can(user, 'view', repo, holder.current()))
    ) {
      return reply.code(400).send({ error: `The repository ${repo} is not in factory.yaml.` });
    }
    let repos: string[] | null = null;
    if (repo) repos = [repo];
    else if (!can(user, 'admin', null, holder.current()))
      repos = holder
        .current()
        .repositories.map((r) => r.repo)
        .filter(visible(user));
    const now = new Date();
    const fromText = q.from ?? holder.current().reports.defaultFrom;
    const period = parsePeriod(fromText, q.to ?? '', now);
    if (!period.ok) return reply.code(400).send({ error: period.error });
    const facts = await store.flowFacts(repos, period.from, period.to);
    return { ...buildFlowReport({ repo, from: period.from, to: period.to, now, ...facts }), fromText };
  });
}
