import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { ConfigHolder } from '../config-holder';
import { EditorError, type RepositoryEditor } from '../settings/repository-editor';
import type { User } from './access';
import {
  badBody,
  RepositoryExportBody,
  RepositoryImportBody,
  RepositoryItemBody,
  RepositoryPreviewBody,
} from './bodies';
import { AppQuery } from './queries';
import { adminGuard } from './settings';

export function registerSettingsRepositoryRoutes(
  app: FastifyInstance,
  deps: { holder: ConfigHolder; editor: RepositoryEditor; requestUser: (req: FastifyRequest) => User },
) {
  const { holder, editor, requestUser } = deps;
  const admin = adminGuard(holder, requestUser, 'the repository settings');
  const base = '/api/settings/repositories';

  function post<S extends z.ZodType>(path: string, schema: S, run: (body: z.infer<S>) => Promise<unknown>) {
    app.post(`${base}/${path}`, async (req, reply) => {
      if (!admin(req, reply)) return reply;
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
        return reply.code(400).send({ error: `Wrong request body: ${issues}.` });
      }
      try {
        return await run(parsed.data);
      } catch (err) {
        if (err instanceof EditorError) return reply.code(err.status).send(err.body);
        throw err;
      }
    });
  }

  post('preview', RepositoryPreviewBody, (b) => editor.preview(b));
  post('check', RepositoryItemBody, (b) => editor.check(b.item));
  post('label', RepositoryItemBody, (b) => editor.label(b.item));
  post('export', RepositoryExportBody, (b) => editor.export(b.repos, b.mode));
  post('import', RepositoryImportBody, (b) => editor.import(b.text));

  app.get(`${base}/installations`, async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const query = AppQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    try {
      return await editor.installations(query.data.app);
    } catch (err) {
      if (err instanceof EditorError) return reply.code(err.status).send(err.body);
      throw err;
    }
  });
}
