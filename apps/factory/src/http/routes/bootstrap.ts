import { type Client, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { findRepo } from '../../config/select';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { badBody } from '../bodies';
import { BootstrapParams } from '../queries';
import type { RepositoryBootstrap } from '../../bootstrap/bootstrap';
import { type Config, type RepoConfig, parseConfigText } from '../../config';
import type { ConfigHolder } from '../../config-holder';
import type { SettingsService } from '../../settings/service';
import type { Store } from '../../db/store';
import type { CodeHost } from '../../github/code-host';
import { PIPELINE_PATH } from '../../pipeline/load';
import { startedOnboarding } from '../../temporal/onboarding';
import { onboardingWorkflow } from '../../temporal/workflows';
import { errorMessage, log } from '../../util';
import { adminGuard } from '../guards';

const Body = z
  .object({ item: z.unknown().optional(), mode: z.enum(['template', 'agent']).default('template') })
  .strict();

const WRITE_OFF = 'GitHub writes are off (github.write: false). The factory cannot open the bootstrap PR.';
const EXISTS = '.ai-factory/pipeline.yaml already exists on the default branch.';

const ONBOARDING = 'An onboarding run of this repository is running.';
const OPEN_PR = 'A bootstrap PR is open. Merge it or close it first.';
const CHECK_RUNS = 'An environment check of this repository is running.';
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
    store: {
      onboarding: Pick<Store['onboarding'], 'getOnboarding' | 'startOnboarding' | 'saveOnboarding'>;
      environmentChecks: Pick<Store['environmentChecks'], 'getEnvironmentCheck'>;
    };
    temporal: Client;
    codeHost?: CodeHost;
  },
): void {
  const { holder, settings, bootstrap, store, temporal, codeHost } = deps;
  const onboardingRuns = async (repo: string) =>
    (await store.onboarding.getOnboarding(repo))?.report.state === 'running';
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

  const startAgent = async (repo: RepoConfig, config: Config, reply: FastifyReply) => {
    const refuse = (error: string) => reply.code(409).send({ error });
    if (!codeHost?.write) return refuse(WRITE_OFF);
    if (await onboardingRuns(repo.repo)) return refuse(ONBOARDING);
    if ((await store.environmentChecks.getEnvironmentCheck(repo.repo))?.state === 'running') return refuse(CHECK_RUNS);
    const base = await codeHost.defaultBranchReader(repo);
    if ((await base.read(PIPELINE_PATH)) !== null) return refuse(EXISTS);
    if (await bootstrap.openPullRequestOf(repo)) return refuse(OPEN_PR);
    const { model, maxRounds, maxMinutes, maxCostUsd } = config.onboarding;
    const report = startedOnboarding(repo.repo, maxRounds);
    if (!(await store.onboarding.startOnboarding(repo.repo, report))) return refuse(ONBOARDING);
    try {
      await temporal.workflow.start(onboardingWorkflow, {
        taskQueue: config.temporal.taskQueue,
        workflowId: `onboarding/${repo.repo}`,
        args: [{ repo: repo.repo, maxRounds, limits: { model, maxCostUsd, maxSeconds: Math.round(maxMinutes * 60) } }],
      });
    } catch (err) {
      const error = errorMessage(err);
      await store.onboarding.saveOnboarding(repo.repo, {
        ...report,
        state: 'error',
        error,
        finishedAt: new Date().toISOString(),
      });
      if (err instanceof WorkflowExecutionAlreadyStartedError) return refuse(ONBOARDING);
      throw err;
    }
    return reply.code(202).send(report);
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
      if (mode === 'agent')
        return await bootstrap.serial(found.repo.repo, () => startAgent(found.repo, found.config, reply));
      const result = await bootstrap.openPullRequest(found.repo, found.repo.gitAuthor ?? found.config.gitAuthor, () =>
        onboardingRuns(found.repo.repo),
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
