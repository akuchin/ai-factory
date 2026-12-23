import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Task } from '../../domain/task';
import { type Action, can } from '../../access/access';
import { sendResult, type RouteContext } from './context';
import { requestUser } from '../auth';
import { badBody, NewCommentBody, TranslateCommentBody } from '../bodies';
import { CommentParams } from '../queries';
import { parseId } from '../params';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'holder' | 'oidc' | 'comments' | 'withTask' | 'authorOf' | 'sameUser'>,
): void {
  const { holder, oidc, comments, withTask, authorOf, sameUser } = ctx;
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
      const translated = await comments.translate(task, parsed.data);
      if (!translated.ok) return sendResult(reply, translated);
      return { text: translated.text };
    }),
  );

  const commentRoute = (
    action: Action,
    run: (task: Task, commentId: number, reply: FastifyReply, req: FastifyRequest) => Promise<unknown>,
  ) =>
    withTask(action, async (task, req, reply) => {
      const wrong = reviewGuard(task, reply);
      if (wrong) return wrong;
      const params = CommentParams.safeParse(req.params);
      if (!params.success) return badBody(reply, params.error);
      const commentId = parseId(params.data.commentId);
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
