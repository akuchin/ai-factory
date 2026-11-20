import type { FastifyInstance } from 'fastify';
import { EpicActionBody } from '../bodies';
import { type EpicAction, epicActionSignal } from '../../temporal/workflows';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { temporal, withTask, badBody } = ctx;

  app.post(
    '/api/tasks/:id/epic/action',
    withTask('approve', async (task, req, reply) => {
      if (task.kind !== 'epic') return reply.code(409).send({ error: 'The task is not an epic.' });
      if (task.state !== 'epic_blocked' && task.state !== 'stories_running') {
        return reply.code(409).send({ error: `An epic in the state "${task.state}" takes no decision.` });
      }
      const parsed = EpicActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const a = parsed.data;
      if ((a.action === 'skip' || a.action === 'restart') && !a.key)
        return reply.code(400).send({ error: 'Give the key of the story.' });
      let signal: EpicAction;
      if (a.action === 'skip' || a.action === 'restart') signal = { action: a.action, key: a.key ?? '' };
      else if (a.action === 'replan') signal = { action: a.action, instruction: (a.instruction ?? '').trim() };
      else signal = { action: a.action };
      await temporal.workflow.getHandle(task.workflowId).signal(epicActionSignal, signal);
      return { ok: true };
    }),
  );
}
