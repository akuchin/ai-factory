import type { FastifyInstance } from 'fastify';
import type { SpecTranslationDto } from '@ai-factory/shared';
import { AnswerQuestionsBody, ApproveSpecBody, badBody } from '../bodies';
import { SpecParams, SpecQuery } from '../queries';
import { parseId } from '../params';
import { type RouteContext, sendResult } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'commands' | 'queries' | 'withTask' | 'authorOf' | 'approvalOf'>,
): void {
  const { commands, queries, withTask, authorOf, approvalOf } = ctx;

  app.get(
    '/api/tasks/:id/spec/:version/translation',
    withTask('view', async (task, req, reply) => {
      const params = SpecParams.safeParse(req.params);
      if (!params.success) return badBody(reply, params.error);
      const query = SpecQuery.safeParse(req.query);
      if (!query.success) return badBody(reply, query.error);
      const found = await queries.specTranslation.translate(task, parseId(params.data.version), query.data.lang);
      if (!found.ok) return sendResult(reply, found);
      return found.translation satisfies SpecTranslationDto;
    }),
  );

  app.post(
    '/api/tasks/:id/spec/approve',
    withTask('approve', async (task, req, reply) => {
      const wrong = commands.precheck('approveSpec', task);
      if (wrong) return sendResult(reply, wrong);
      const parsed = ApproveSpecBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      return sendResult(reply, await commands.approveSpec(task, parsed.data, approvalOf(req)));
    }),
  );

  app.post(
    '/api/tasks/:id/spec/answers',
    withTask('view', async (task, req, reply) => {
      const wrong = commands.precheck('answerQuestions', task);
      if (wrong) return sendResult(reply, wrong);
      const parsed = AnswerQuestionsBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      return sendResult(reply, await commands.answerQuestions(task, parsed.data, authorOf(req), approvalOf(req)));
    }),
  );

  app.post(
    '/api/tasks/:id/spec/request-changes',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.requestChanges(task))),
  );
}
