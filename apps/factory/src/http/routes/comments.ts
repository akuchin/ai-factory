import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Task } from '../../domain/task';
import { type Action, can } from '../access';
import { sendResult } from './context';
import { requestUser } from '../auth';
import { NewCommentBody, TranslateCommentBody } from '../bodies';
import { CommentParams } from '../queries';
import { parseId } from '../params';
import { repoLanguages } from '../../config';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<
    RouteContext,
    'holder' | 'translators' | 'oidc' | 'comments' | 'withTask' | 'badBody' | 'authorOf' | 'sameUser'
  >,
): void {
  const { holder, translators, oidc, comments, withTask, badBody, authorOf, sameUser } = ctx;
  const reviewGuard = (task: Task, reply: FastifyReply) => {
    const wrong = comments.reviewError(task);
    return wrong ? sendResult(reply, wrong) : null;
  };

  const languageError = (task: Task, lang: string | undefined): string | null => {
    const allowed = repoLanguages(holder.current(), task.repo);
    if (lang && allowed.includes(lang)) return null;
    return allowed.length ? `Use lang=${allowed.join(' or ')}.` : 'This repository has no review languages.';
  };

  app.post(
    '/api/tasks/:id/comments',
    withTask('view', async (task, req, reply) => {
      const wrong = reviewGuard(task, reply);
      if (wrong) return wrong;
      const parsed = NewCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const { bodyOriginal, lang } = parsed.data;
      if (bodyOriginal?.trim()) {
        const bad = languageError(task, lang);
        if (bad) return reply.code(400).send({ error: bad });
      } else if (lang !== undefined) {
        return reply.code(400).send({ error: 'A comment with no original text has no language.' });
      }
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
      const bad = languageError(task, parsed.data.lang);
      if (bad) return reply.code(400).send({ error: bad });
      const text = parsed.data.text.trim();
      if (!text) return reply.code(400).send({ error: 'Write the comment text.' });
      const translator = translators?.forRepo(task.repo);
      if (!translator) return reply.code(503).send({ error: 'The factory has no translator.' });
      try {
        const english = (await translator.translateComment(text, parsed.data.lang, 'en')).trim();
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
