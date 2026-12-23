import type { FastifyInstance } from 'fastify';
import { badBody, EpicActionBody } from '../bodies';
import { type RouteContext, sendResult } from './context';

export function register(app: FastifyInstance, ctx: Pick<RouteContext, 'commands' | 'withTask'>): void {
  const { commands, withTask } = ctx;

  app.post(
    '/api/tasks/:id/epic/action',
    withTask('approve', async (task, req, reply) => {
      const wrong = commands.precheck('epicAction', task);
      if (wrong) return sendResult(reply, wrong);
      const parsed = EpicActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      return sendResult(reply, await commands.epicAction(task, parsed.data));
    }),
  );
}
