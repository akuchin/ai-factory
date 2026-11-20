import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Task } from '../../domain/task';
import { type Action, can } from '../access';
import { requestUser } from '../auth';
import { NewCommentBody, TranslateCommentBody } from '../bodies';
import { checkNewComment } from '../comments';
import { parseId } from '../params';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

const COMMENTS_ONLY_IN_REVIEW = 'Comments are possible only during the spec review.';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, holder, translator, oidc, withTask, badBody, authorOf, sameUser } = ctx;

  app.post(
    '/api/tasks/:id/comments',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
      const parsed = NewCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const checked = await checkNewComment(parsed.data, (v) => store.getSpecVersion(task.id, v));
      if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
      return { ...(await store.addComment({ taskId: task.id, ...checked.comment, ...authorOf(req) })), mine: true };
    }),
  );

  app.post(
    '/api/tasks/:id/comments/translate',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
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
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
      const commentId = parseId((req.params as { commentId?: string }).commentId);
      if (commentId === null) return reply.code(400).send({ error: 'The comment ID must be a positive integer.' });
      return run(task, commentId, reply, req);
    });

  app.delete(
    '/api/tasks/:id/comments/:commentId',
    commentRoute('view', async (task, commentId, reply, req) => {
      const user = requestUser(req);
      if (oidc) {
        const author = await store.commentAuthor(task.id, commentId);
        if (
          author !== undefined &&
          !(author && sameUser(user, author)) &&
          !can(user, 'approve', task.repo, holder.current())
        ) {
          return reply.code(403).send({ error: 'Only the author of the comment or an approver can remove it.' });
        }
      }
      const ok = await store.removeOpenComment(task.id, commentId);
      if (!ok) return reply.code(409).send({ error: 'Only an open comment that no run used can be removed.' });
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/comments/:commentId/resolve',
    commentRoute('view', async (task, commentId, reply) => {
      const ok = await store.resolveComment(task.id, commentId);
      if (!ok) return reply.code(409).send({ error: 'The comment is already resolved.' });
      return { ok: true };
    }),
  );
}
