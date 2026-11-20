import type { FastifyInstance } from 'fastify';
import { type SpecTranslationDto, type TranslationLang, TRANSLATION_LANGS } from '@ai-factory/shared';
import { AnswerQuestionsBody, ApproveSpecBody } from '../bodies';
import { checkAnswers } from '../comments';
import { parseId } from '../params';
import { approveSpecSignal, requestChangesSignal } from '../../temporal/workflows';
import { translateVersion, versionItems } from '../../translation/service';
import { errorMessage, log } from '../../util';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, temporal, translator, withTask, badBody, authorOf, approvalOf } = ctx;

  app.get(
    '/api/tasks/:id/spec/:version/translation',
    withTask('view', async (task, req, reply): Promise<SpecTranslationDto | undefined> => {
      const { version: v, lang } = { ...(req.params as { version?: string }), ...(req.query as { lang?: string }) };
      if (!(TRANSLATION_LANGS as readonly string[]).includes(lang ?? '')) {
        reply.code(400).send({ error: `Use lang=${TRANSLATION_LANGS.join(' or ')}.` });
        return;
      }
      const l = lang as TranslationLang;
      const version = parseId(v);
      const items = version === null ? null : await versionItems(store, task.id, version);
      if (version === null || !items) {
        reply.code(404).send({ error: 'Spec version not found.' });
        return;
      }
      const hashes = items.map((i) => i.hash);
      let found: Map<string, string>;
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
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      const parsed = ApproveSpecBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const { version } = parsed.data;
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== version) {
        return reply
          .code(409)
          .send({ error: `Only the last version (v${latest?.version ?? 0}) can be approved. Reload the page.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(approveSpecSignal, { version, ...approvalOf(req) });
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/answers',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      const parsed = AnswerQuestionsBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== parsed.data.version) {
        return reply
          .code(409)
          .send({ error: `Only the last version (v${latest?.version ?? 0}) can get answers. Reload the page.` });
      }
      const spec = await store.getSpecVersion(task.id, latest.version);
      if (!spec) return reply.code(409).send({ error: 'The spec version does not exist.' });
      const checked = checkAnswers(parsed.data, spec);
      if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
      await store.saveAnswers(task.id, spec.version, checked.answers);
      for (const c of checked.comments) await store.addComment({ taskId: task.id, ...c, ...authorOf(req) });
      const handle = temporal.workflow.getHandle(task.workflowId);
      // Open comments of the person also go to the revision. With them, the recommended answers are not enough.
      if (checked.allRecommended && (await store.openComments(task.id)).length === 0) {
        await handle.signal(approveSpecSignal, { version: spec.version, ...approvalOf(req) });
        return { ok: true, approved: true };
      }
      await handle.signal(requestChangesSignal);
      return { ok: true, approved: false };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/request-changes',
    withTask('approve', async (task, _req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      if ((await store.openComments(task.id)).length === 0) {
        return reply.code(409).send({ error: 'Add one or more comments first.' });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(requestChangesSignal);
      return { ok: true };
    }),
  );
}
