import type { FastifyInstance } from 'fastify';
import type { SpecTranslationDto } from '@ai-factory/shared';
import { repoLanguages } from '../../config';
import { AnswerQuestionsBody, ApproveSpecBody } from '../bodies';
import { SpecParams, SpecQuery } from '../queries';
import { parseId } from '../params';
import { translateVersion, versionItems } from '../../translation/service';
import { errorMessage, log } from '../../util';
import { type RouteContext, sendResult } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<
    RouteContext,
    'store' | 'commands' | 'holder' | 'translators' | 'withTask' | 'badBody' | 'authorOf' | 'approvalOf'
  >,
): void {
  const { store, commands, holder, translators, withTask, badBody, authorOf, approvalOf } = ctx;

  app.get(
    '/api/tasks/:id/spec/:version/translation',
    withTask('view', async (task, req, reply): Promise<SpecTranslationDto | undefined> => {
      const params = SpecParams.safeParse(req.params);
      if (!params.success) return badBody(reply, params.error);
      const query = SpecQuery.safeParse(req.query);
      if (!query.success) return badBody(reply, query.error);
      const { version: v } = params.data;
      const { lang } = query.data;
      const allowed = repoLanguages(holder.current(), task.repo);
      if (!lang || !allowed.includes(lang)) {
        const error = allowed.length ? `Use lang=${allowed.join(' or ')}.` : 'This repository has no review languages.';
        reply.code(400).send({ error });
        return;
      }
      const l = lang;
      const version = parseId(v);
      const items = version === null ? null : await versionItems(store, task.id, version);
      if (version === null || !items) {
        reply.code(404).send({ error: 'Spec version not found.' });
        return;
      }
      const hashes = items.map((i) => i.hash);
      let found: Map<string, string>;
      const translator = translators?.forRepo(task.repo);
      if (!translator) found = new Map();
      else {
        try {
          found = await translateVersion({ store, translator }, task.id, version, l);
        } catch (err) {
          log('http', `Translation of task ${task.id} spec v${version} (${l}) failed: ${errorMessage(err)}`);
          found = await store.getTranslations(l, hashes);
        }
      }
      return { version, lang: l, translations: Object.fromEntries(found) };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/approve',
    withTask('approve', async (task, req, reply) => {
      const wrong = commands.precheck('approveSpec', task);
      if (wrong) return sendResult(reply, wrong);
      const parsed = ApproveSpecBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const withPaths = (holder.current().repositories.find((r) => r.repo === task.repo)?.with ?? []).map(
        (w) => w.path,
      );
      const unknown = (parsed.data.repos ?? []).filter((r) => !withPaths.includes(r));
      if (unknown.length) {
        return reply.code(400).send({
          error: `Not a path of a "with" repository: ${unknown.join(', ')}. The correct paths: ${withPaths.join(', ') || '(none)'}.`,
        });
      }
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
