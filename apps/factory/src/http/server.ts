import { existsSync } from 'node:fs';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { ApprovalUser, UiConfigDto } from '@ai-factory/shared';
import { createCommentCommands } from '../commands/comment-commands';
import { createTaskCommands } from '../commands/task-commands';
import type { WorkflowSignals } from '../commands/workflow-signals';
import { createEnvironmentCheckCommands } from '../commands/environment-check-commands';
import { createOnboardingCommands } from '../commands/onboarding-commands';
import type { WorkflowStarter } from '../commands/workflow-starter';
import { RepositoryBootstrap } from '../bootstrap/bootstrap';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { createReportQueries } from '../queries/reports';
import { createRepositoryQueries } from '../queries/repositories';
import { createSpecTranslationQueries } from '../queries/spec-translation';
import type { Task } from '../domain/task';
import { type Action, type User, NONE_USER, authMode, can } from '../access/access';
import type { RepositoryEditor } from '../settings/repository-editor';
import type { SettingsService } from '../settings/service';
import { requestUser, setupAuth } from './auth';
import { register as registerSettingsRepositories } from './routes/settings-repositories';
import { Redactor } from '../events/log';
import { FileObjectStore } from '../storage/file-store';
import type { ObjectStore } from '../storage/object-store';
import type { Runner } from '../runner/types';
import { register as registerSettings } from './routes/settings';
import { register as registerToolLocks } from './routes/tool-locks';
import { register as registerApiTokens } from './routes/api-tokens';
import { register as registerProfile } from './routes/profile';
import { type ChangeSource, ChangeHub } from '../events/change-hub';
import { badBody } from './bodies';
import { parseId } from './params';
import { IdParams } from './queries';
import type { RouteContext } from './routes/context';
import { register as registerBootstrap } from './routes/bootstrap';
import { register as registerComments } from './routes/comments';
import { register as registerEpic } from './routes/epic';
import { register as registerReports } from './routes/reports';
import { register as registerDiagnostics } from './routes/diagnostics';
import { register as registerRunners } from './routes/runners';
import { register as registerRuns } from './routes/runs';
import { register as registerEnvironmentCheck } from './routes/environment-check';
import type { CodeHost } from '../code-host/code-host';
import { register as registerSpec } from './routes/spec';
import { register as registerTasks } from './routes/tasks';
import type { RepoTranslators } from '../translation/select';
import { errorMessage, log } from '../util';

export { ChangeHub } from '../events/change-hub';

interface ServerDeps {
  holder: ConfigHolder;
  store: Store;
  signals: WorkflowSignals;
  workflows: WorkflowStarter;
  translators?: RepoTranslators | null;
  recheckRepositories: () => Promise<void>;
  settings: SettingsService;
  editor?: RepositoryEditor;
  bootstrap?: RepositoryBootstrap;
  codeHost?: CodeHost;
  env?: NodeJS.ProcessEnv;
  runner?: Pick<Runner, 'lockTools'>;
  objects?: ObjectStore;
  redactor?: Redactor;
}

export async function buildHttpApp(deps: ServerDeps & { changes: ChangeSource }) {
  const { holder, store, signals, workflows } = deps;
  const startConfig = holder.current();
  const translators = deps.translators ?? null;
  const app = Fastify({ logger: false });
  const tokenKey = await setupAuth(app, holder, { tokens: store.apiTokens, profiles: store.profiles });

  const oidc = authMode({ authProviders: startConfig.authProviders ?? [] }) === 'oidc';
  const sameUser = (user: User, id: { providerId: string; sub: string }) =>
    user.providerId === id.providerId && user.sub === id.sub;
  const authorOf = (req: FastifyRequest) => {
    if (!oidc) return { author: NONE_USER.name };
    const u = requestUser(req);
    return { author: u.name, authorProvider: u.providerId, authorSub: u.sub };
  };
  const approvalOf = (req: FastifyRequest): { user?: ApprovalUser } => {
    if (!oidc) return {};
    const u = requestUser(req);
    return { user: { providerId: u.providerId, sub: u.sub, name: u.name } };
  };

  const visible = (user: User) => (repo: string) => can(user, 'view', repo, holder.current());

  const withTask =
    (action: Action, handler: (task: Task, req: FastifyRequest, reply: FastifyReply, user: User) => unknown) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const params = IdParams.safeParse(req.params);
      if (!params.success) return badBody(reply, params.error);
      const id = parseId(params.data.id);
      if (id === null) return reply.code(400).send({ error: 'The task ID must be a positive integer.' });
      const task = await store.tasks.getTask(id);
      const user = requestUser(req);
      if (!task || !can(user, 'view', task.repo, holder.current()))
        return reply.code(404).send({ error: 'Task not found.' });
      if (action !== 'view' && !can(user, action, task.repo, holder.current())) {
        return reply.code(403).send({ error: 'You cannot do this action on this repository.' });
      }
      return handler(task, req, reply, user);
    };

  app.get('/api/health', async () => ({ ok: true }));

  app.get(
    '/api/config',
    async (): Promise<UiConfigDto> => ({
      publicUrl: holder.current().publicUrl,
      docsUrl: holder.current().docsUrl,
      temporalUiUrl: holder.current().temporal.uiUrl,
      temporalNamespace: holder.current().temporal.namespace,
    }),
  );

  const ctx: RouteContext = {
    store,
    commands: createTaskCommands({ store, signals, holder }),
    comments: createCommentCommands({ store, holder, translators }),
    queries: {
      reports: createReportQueries({ store, holder }),
      repositories: createRepositoryQueries({ store, holder, env: deps.env ?? process.env }),
      specTranslation: createSpecTranslationQueries({ store, holder, translators }),
    },
    holder,
    objects: deps.objects ?? new FileObjectStore(deps.holder.current().dataDir),
    oidc,
    changes: deps.changes,
    recheckRepositories: deps.recheckRepositories,
    withTask,
    authorOf,
    approvalOf,
    sameUser,
    visible,
  };
  registerTasks(app, ctx);
  registerSpec(app, ctx);
  registerComments(app, ctx);
  registerEpic(app, ctx);
  registerRuns(app, ctx);
  registerReports(app, ctx);
  registerRunners(app, ctx);

  registerProfile(app, { holder, profiles: store.profiles });
  registerSettings(app, { holder, settings: deps.settings });
  if (tokenKey) registerApiTokens(app, { holder, tokens: store.apiTokens, key: tokenKey });
  if (deps.runner) registerToolLocks(app, { holder, toolLocks: store.toolLocks, runner: deps.runner });
  if (deps.editor) registerSettingsRepositories(app, { holder, editor: deps.editor });
  if (deps.bootstrap)
    registerBootstrap(app, {
      holder,
      settings: deps.settings,
      bootstrap: deps.bootstrap,
      onboarding: createOnboardingCommands({ store, workflows, codeHost: deps.codeHost, bootstrap: deps.bootstrap }),
    });
  if (deps.codeHost) {
    const environmentChecks = createEnvironmentCheckCommands({
      store,
      workflows,
      codeHost: deps.codeHost,
      bootstrap: deps.bootstrap ?? new RepositoryBootstrap(deps.codeHost),
    });
    registerEnvironmentCheck(app, { holder, store, environmentChecks });
  }

  if (existsSync(startConfig.dashboardDir)) {
    await app.register(fastifyStatic, { root: startConfig.dashboardDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
      return reply.sendFile('index.html');
    });
  } else {
    log('http', `No dashboard build in ${startConfig.dashboardDir}. Only the API is available.`);
  }

  app.setErrorHandler((err, _req, reply) => {
    const code = (err as { statusCode?: unknown }).statusCode;
    if (typeof code === 'number' && Number.isInteger(code) && code >= 400 && code < 500) {
      reply.code(code).send({ error: errorMessage(err) });
      return;
    }
    log('http', `error: ${errorMessage(err)}`);
    reply.code(500).send({ error: 'Internal server error.' });
  });

  await registerDiagnostics(app, { ...ctx, redactor: deps.redactor ?? new Redactor([]) });

  return app;
}

export async function startHttpServer(deps: ServerDeps) {
  const config = deps.holder.current();
  const hub = new ChangeHub(config.databaseUrl);
  await hub.start();
  const app = await buildHttpApp({ ...deps, changes: hub });
  await app.listen({ host: config.listenHost, port: config.listenPort });
  log('http', `Dashboard on http://${config.listenHost}:${config.listenPort} (public URL ${config.publicUrl})`);
  return {
    changes: hub,
    async close() {
      await hub.stop();
      await app.close();
    },
  };
}
