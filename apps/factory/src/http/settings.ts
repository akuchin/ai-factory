import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ConfigHolder } from '../config-holder';
import type { SettingsService } from '../settings/service';
import { can, type User } from './access';
import { SettingsTextBody } from './bodies';

export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: { holder: ConfigHolder; settings: SettingsService; requestUser: (req: FastifyRequest) => User },
) {
  const { holder, settings, requestUser } = deps;
  const admin = (req: FastifyRequest, reply: FastifyReply) => {
    if (can(requestUser(req), 'admin', null, holder.current())) return true;
    void reply.code(403).send({ error: 'Only an admin can use the settings.' });
    return false;
  };

  app.get('/api/settings', async (req, reply) => {
    if (!admin(req, reply)) return reply;
    return settings.readFile();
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
}
