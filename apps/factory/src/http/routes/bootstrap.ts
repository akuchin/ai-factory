import { findRepo } from '../../config/select';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { badBody } from '../bodies';
import { BootstrapParams } from '../queries';
import type { RepositoryBootstrap } from '../../bootstrap/bootstrap';
import { EXISTS, type OnboardingCommands, WRITE_OFF } from '../../commands/onboarding-commands';
import { ONBOARDING } from '../../commands/repository-runs';
import { type Config, type RepoConfig, parseConfigText } from '../../config';
import type { ConfigHolder } from '../../config-holder';
import type { SettingsService } from '../../settings/service';
import { errorMessage, log } from '../../util';
import { adminGuard } from '../guards';
import { sendResult } from './context';

const Body = z
  .object({ item: z.unknown().optional(), mode: z.enum(['template', 'agent']).default('template') })
  .strict();

const SAVED_ONLY = 'The agent mode needs a saved repository. Save it first.';

type Resolved = { ok: true; repo: RepoConfig; config: Config } | { ok: false; code: number; error: string };

function withItem(text: string, name: string, item: unknown): string {
  const doc = parseDocument(text);
  const list = (doc.toJS() as { repositories?: unknown } | null)?.repositories;
  const items = Array.isArray(list) ? list : [];
  const at = items.findIndex((x) => (x as { repo?: unknown } | null)?.repo === name);
  if (at >= 0) doc.setIn(['repositories', at], item);
  else doc.addIn(['repositories'], item);
  return String(doc);
}

export function register(
  app: FastifyInstance,
  deps: {
    holder: ConfigHolder;
    settings: SettingsService;
    bootstrap: RepositoryBootstrap;
    onboarding: OnboardingCommands;
  },
): void {
  const { holder, settings, bootstrap, onboarding } = deps;
  const url = '/api/repositories/:owner/:name/bootstrap';
  const admin = adminGuard(holder, 'Only an admin can use the bootstrap.');

  const resolve = async (name: string, item: unknown): Promise<Resolved> => {
    if (item === undefined) {
      const config = holder.current();
      const repo = findRepo(config, name);
      return repo ? { ok: true, repo, config } : { ok: false, code: 404, error: 'Repository not found.' };
    }
    if ((item as { repo?: unknown } | null)?.repo !== name) {
      return { ok: false, code: 400, error: `The item must have repo: ${name}.` };
    }
    const { text } = await settings.readFile();
    const parsed = parseConfigText(withItem(text, name, item));
    if (!parsed.ok) {
      const errors = parsed.errors.map((e) => (e.key ? `${e.key}: ${e.message}` : e.message));
      return { ok: false, code: 400, error: errors.join('; ') };
    }
    const repo = findRepo(parsed.config, name);
    if (!repo) return { ok: false, code: 400, error: `The item must have repo: ${name}.` };
    return { ok: true, repo, config: parsed.config };
  };

  const fail = (reply: FastifyReply, err: unknown) => {
    const message = errorMessage(err);
    log('http', `bootstrap error: ${message}`);
    return reply.code(502).send({ error: message });
  };

  app.post(url, async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const body = Body.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const { item, mode } = body.data;
    if (mode === 'agent' && item !== undefined) return reply.code(400).send({ error: SAVED_ONLY });
    const found = await resolve(`${params.data.owner}/${params.data.name}`, item);
    if (!found.ok) return reply.code(found.code).send({ error: found.error });
    try {
      if (mode === 'agent') {
        const started = await onboarding.start(found.repo, found.config);
        return started.ok ? reply.code(202).send(started.report) : sendResult(reply, started);
      }
      const result = await bootstrap.openPullRequest(found.repo, found.repo.gitAuthor ?? found.config.gitAuthor, () =>
        onboarding.isRunning(found.repo.repo),
      );
      if (result.kind === 'onboarding') return reply.code(409).send({ error: ONBOARDING });
      if (result.kind === 'write_off') return reply.code(409).send({ error: WRITE_OFF });
      if (result.kind === 'exists') return reply.code(409).send({ error: EXISTS });
      return { created: result.created, pr: result.pr };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(url, async (req, reply) => {
    if (!admin(req, reply)) return reply;
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const found = await resolve(`${params.data.owner}/${params.data.name}`, undefined);
    if (!found.ok) return reply.code(found.code).send({ error: found.error });
    try {
      return { pr: await bootstrap.openPullRequestOf(found.repo) };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
