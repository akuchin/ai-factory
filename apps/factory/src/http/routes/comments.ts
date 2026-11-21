import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Task } from '../../domain/task';
import { type Action, can } from '../access';
import { sendResult } from './context';
import { requestUser } from '../auth';
import { NewCommentBody, TranslateCommentBody } from '../bodies';
import { parseId } from '../params';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<
    RouteContext,
    'holder' | 'translator' | 'oidc' | 'comments' | 'withTask' | 'badBody' | 'authorOf' | 'sameUser'
  >,
): void {
  const { holder, translator, oidc, comments, withTask, badBody, authorOf, sameUser } = ctx;
  const reviewGuard = (task: Task, reply: FastifyReply) => {
    const wrong = comments.reviewError(task);
    return wrong ? sendResult(reply, wrong) : null;
  };

  app.post(
    '/api/tasks/:id/comments',
    withTask('view', async (task, req, reply) => {
      const wrong = reviewGuard(task, reply);
      if (wrong) return wrong;
      const parsed = NewCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const added = await comments.add(task, parsed.data, authorOf(req));
      if (!added.ok) return sendResult(reply, added);
      return { ...added.saved, mine: true };
    }),
  );

  app.post(
    '/api/tasks/:id/comments/translate',
    withTask('view', async (task, req, reply) => {
      const wrong = reviewGuard(task, reply);
      if (wrong) return wrong;
      const parsed = TranslateCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const text = parsed.data.text.trim();
      if (!text) return reply.code(400).send({ error: 'Write the comment text.' });
      if (!translator) return reply.code(503).send({ error: 'The factory has no translator.' });
      try {
        const english = (await translator.translateComment(text, 'ru', 'en')).trim();
        if (!english) throw new Error('The translator returned an empty text.');
        return { text: english };
      } catch (err) {
        log('http', `Translation of a comment of task ${task.id} failed: ${errorMessage(err)}`);
        return reply.code(502).send({ error: `The translation failed: ${errorMessage(err)}` });
      }
    }),
  );

  const commentRoute = (
    action: Action,
    run: (task: Task, commentId: number, reply: FastifyReply, req: FastifyRequest) => Promise<unknown>,
  ) =>
    withTask(action, async (task, req, reply) => {
      const wrong = reviewGuard(task, reply);
      if (wrong) return wrong;
      const commentId = parseId((req.params as { commentId?: string }).commentId);
      if (commentId === null) return reply.code(400).send({ error: 'The comment ID must be a positive integer.' });
      return run(task, commentId, reply, req);
    });

  app.delete(
    '/api/tasks/:id/comments/:commentId',
    commentRoute('view', async (task, commentId, reply, req) => {
      const user = requestUser(req);
      return sendResult(
        reply,
        await comments.remove(task, commentId, {
          loginOn: oidc,
          isAuthor: (author) => sameUser(user, author),
          canApprove: can(user, 'approve', task.repo, holder.current()),
        }),
      );
    }),
  );

  app.post(
    '/api/tasks/:id/comments/:commentId/resolve',
    commentRoute('view', async (task, commentId, reply) => {
      return sendResult(reply, await comments.resolve(task, commentId));
    }),
  );
}
