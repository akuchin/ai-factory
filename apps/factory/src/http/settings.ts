import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ConfigHolder } from '../config-holder';
import { settingsJsonSchema } from '../settings/json-schema';
import type { SettingsService } from '../settings/service';
import { can, type User } from './access';
import { badBody, SettingsSaveBody, SettingsTextBody } from './bodies';
import { SettingsNameParams } from './queries';

export function adminGuard(holder: ConfigHolder, requestUser: (req: FastifyRequest) => User, what = 'the settings') {
  return (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (can(requestUser(req), 'admin', null, holder.current())) return true;
    void reply.code(403).send({ error: `Only an admin can use ${what}.` });
    return false;
  };
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: { holder: ConfigHolder; settings: SettingsService; requestUser: (req: FastifyRequest) => User },
) {
  const { holder, settings, requestUser } = deps;
  const admin = adminGuard(holder, requestUser);

  app.get('/api/settings', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return settings.readFile();
  });

  app.get('/api/settings/schema', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return settingsJsonSchema();
  });

  app.post('/api/settings/validate', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const parsed = SettingsTextBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      return reply.code(400).send({ error: `Wrong request body: ${issues}.` });
    }
    return settings.validate(parsed.data.text);
  });

  app.post('/api/settings/reload', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const result = await settings.reload();
    return reply.code(result.applied ? 200 : 422).send(result);
  });

  app.put('/api/settings', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const parsed = SettingsSaveBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      return reply.code(400).send({ error: `Wrong request body: ${issues}.` });
    }
    let result: Awaited<ReturnType<SettingsService['save']>>;
    try {
      result = await settings.save(parsed.data.text, parsed.data.hash);
    } catch (err) {
      req.log.error({ err }, 'The settings are not saved');
      return reply
        .code(500)
        .send({ error: `The file is not saved: ${(err as NodeJS.ErrnoException).code ?? 'error'}.` });
    }
    if ('kind' in result && result.kind === 'readOnly') {
      return reply.code(409).send({
        error: 'The configuration is read only. Change factory.config in the Helm values or the ConfigMap.',
        readOnly: true,
      });
    }
    if ('kind' in result) {
      return reply.code(409).send({ error: 'The file changed after it was loaded. Load it again.', hash: result.hash });
    }
    return reply.code(result.applied ? 200 : 422).send(result);
  });

  app.get('/api/settings/history', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return settings.history();
  });

  app.get('/api/settings/history/:name', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const params = SettingsNameParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const { name } = params.data;
    if (!settings.isHistoryName(name)) return reply.code(400).send({ error: 'Not a name of a history file.' });
    const file = await settings.historyFile(name);
    if (!file) return reply.code(404).send({ error: 'No such history file.' });
    return file;
  });
}
