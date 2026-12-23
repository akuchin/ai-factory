import type { Client } from '@temporalio/client';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { badBody } from '../bodies';
import { BootstrapParams } from '../queries';
import type { RepositoryBootstrap } from '../../bootstrap/bootstrap';
import type { ConfigHolder } from '../../config-holder';
import type { Store } from '../../db/store';
import { BOOTSTRAP_BRANCH } from '../../domain/branches';
import type { CodeHost } from '../../github/code-host';
import { environmentCheckWorkflow } from '../../temporal/workflows';
import { errorMessage } from '../../util';
import { can, type User } from '../access';

const Body = z.object({ branch: z.enum(['default', 'bootstrap']).default('default') }).strict();

const RUNNING = 'An environment check of this repository is running.';
const ONBOARDING = 'An onboarding run of this repository is running.';
const NO_BOOTSTRAP = 'The bootstrap branch does not exist.';

export function register(
  app: FastifyInstance,
  deps: {
    holder: ConfigHolder;
    store: Store;
    temporal: Client;
    codeHost: CodeHost;
    requestUser: (req: FastifyRequest) => User;
    bootstrap?: RepositoryBootstrap;
  },
): void {
  const { holder, store, temporal, codeHost, requestUser, bootstrap } = deps;
  const serial = <T>(repo: string, job: () => Promise<T>) => (bootstrap ? bootstrap.serial(repo, job) : job());
  const url = '/api/repositories/:owner/:name/environment-check';

  app.post(url, async (req, reply) => {
    const config = holder.current();
    if (!can(requestUser(req), 'admin', null, config)) {
      return reply.code(403).send({ error: 'Only an admin can check the environment.' });
    }
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const body = Body.safeParse(req.body ?? {});
    if (!body.success) return badBody(reply, body.error);
    const name = `${params.data.owner}/${params.data.name}`;
    const repo = config.repositories.find((r) => r.repo === name);
    if (!repo) return reply.code(404).send({ error: 'Repository not found.' });
    const { branch } = body.data;
    if (branch === 'bootstrap' && !(await codeHost.branchExists(repo, BOOTSTRAP_BRANCH))) {
      return reply.code(409).send({ error: NO_BOOTSTRAP });
    }
    const report: EnvironmentCheckReport = {
      repo: name,
      branch,
      sha: null,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      runner: null,
      image: null,
      secrets: false,
      steps: [],
      notFound: [],
      error: null,
    };
    const refused = await serial(name, async () => {
      if ((await store.getOnboarding(name))?.report.state === 'running') return ONBOARDING;
      return (await store.startEnvironmentCheck(name, report)) ? null : RUNNING;
    });
    if (refused) return reply.code(409).send({ error: refused });
    try {
      await temporal.workflow.start(environmentCheckWorkflow, {
        taskQueue: config.temporal.taskQueue,
        workflowId: `environment-check/${name}`,
        args: [{ repo: name, branch }],
      });
    } catch (err) {
      if (err instanceof WorkflowExecutionAlreadyStartedError) return reply.code(409).send({ error: RUNNING });
      await store.finishEnvironmentCheck(name, {
        ...report,
        state: 'error',
        error: errorMessage(err),
        finishedAt: new Date().toISOString(),
      });
      throw err;
    }
    return reply.code(202).send(report);
  });

  app.get(url, async (req, reply) => {
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const name = `${params.data.owner}/${params.data.name}`;
    const config = holder.current();
    if (!can(requestUser(req), 'view', name, config) || !config.repositories.some((r) => r.repo === name)) {
      return reply.code(404).send({ error: 'Repository not found.' });
    }
    return (await store.getEnvironmentCheck(name)) ?? null;
  });
}
