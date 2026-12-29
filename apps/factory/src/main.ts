import { existsSync } from 'node:fs';
import { SimulatedAgent } from './agent/simulated';
import type { Agent } from './agent/types';
import { type Config, configFilePath, loadConfig } from './config';
import { ConfigHolder } from './config-holder';
import { repositoryRows, startListeners } from './startup/listeners';
import { Store } from './db/store';
import { Redactor } from './events/log';
import { RunLogArchive } from './events/run-log-archive';
import { importRunLogs } from './startup/import-run-logs';
import { openObjectStore } from './storage/check';
import type { ObjectStore } from './storage/object-store';
import { LocalGitMirror } from './git/mirror';
import { GitHubTokens } from './github/auth';
import { GitHubPullRequestSource, selectPullRequestSource } from './github/pr-source';
import { RepositoryBootstrap } from './bootstrap/bootstrap';
import { GitHubAccess, GitHubCodeHost } from './github/github';
import { GitHubTracker } from './github/tracker';
import { JiraClient } from './jira/client';
import { JiraTracker } from './jira/tracker';
import { RepoTracker } from './tracker/by-repo';
import type { Tracker } from './tracker/tracker';
import type { CodeHost } from './code-host/code-host';
import { SimulatedPullRequestSource } from './github/simulated-pr';
import { AgentRegistry } from './agent/registry';
import { localCliTools } from './translation/cli/tools';
import { liveTranslators, type RepoTranslators } from './translation/select';
import { startHttpServer } from './http/server';
import { SmtpMailSender } from './notifications/mail-sender';
import { Notifier } from './notifications/notifier';
import { RepositoryEditor } from './settings/repository-editor';
import { SettingsService } from './settings/service';
import { PromptService } from './prompts/service';
import { Poller } from './poller/poller';
import { IssueIntake } from './commands/issue-intake';
import type { WorkflowStarter } from './commands/workflow-starter';
import { PrFollower } from './commands/pr-follower';
import type { WorkflowSignals } from './commands/workflow-signals';
import { createWorkflowSignals } from './temporal/workflow-signals';
import { createWorkflowStarter } from './temporal/workflow-starter';
import { startReloadTimer } from './reload-timer';
import { RepoChecker } from './repo-checker';
import {
  closeLogsWithNoEnd,
  markDetachedRuns,
  removeOrphanWorkspaces,
  scheduleDetachedExpiry,
} from './startup/cleanup';
import { scheduleScreenshotCleanup } from './startup/screenshot-cleanup';
import { dockerEndpointProblems } from './startup/docker-endpoint';
import type { RunnerPool } from './runner/pool';
import { startRunners } from './startup/runners';
import { uploadLocalFiles } from './startup/upload-local';
import { prepareStore } from './startup/store';
import { saveBranches } from './startup/save-branches';
import { connectTemporal, createWorker } from './startup/worker';
import { errorMessage, log } from './util';

function logStart(config: Config, tokens: GitHubTokens) {
  log('main', `Repositories: ${config.repositories.map((r) => r.repo).join(', ')}`);
  for (const r of config.repositories) {
    const missing = tokens.missingEnv(r.auth);
    if (missing) log('main', `Warning: ${missing} is not set. ${r.repo} cannot be polled.`);
  }
}

function logAgents(config: Config) {
  const repoAgents = config.repositories.filter((r) => r.agent).map((r) => `${r.repo}: ${r.agent}`);
  log(
    'main',
    `Agent: ${config.agent}${repoAgents.length ? ` (${repoAgents.join(', ')})` : ''}. ` +
      `GitHub writes: ${config.github.write ? 'on' : 'off'}.`,
  );
}

async function connectStore(config: Config): Promise<Store> {
  const store = Store.connect(config.databaseUrl);
  try {
    await prepareStore(store.pool);
  } catch {
    await store.close();
    process.exit(1);
  }
  await store.repositories.syncRepositories(repositoryRows(config));
  return store;
}

function createAgents(config: Config, holder: ConfigHolder, prompts: PromptService): Record<string, Agent> {
  const registry = new AgentRegistry(holder, prompts, new SimulatedAgent(config.simulation.stepSeconds));
  registry.sync();
  holder.onReplace(() => registry.sync());
  return registry.agents;
}

function startHttp(o: {
  holder: ConfigHolder;
  store: Store;
  signals: WorkflowSignals;
  workflows: WorkflowStarter;
  translators: RepoTranslators | null;
  checker: RepoChecker;
  tracker: Tracker;
  codeHost: CodeHost;
  bootstrap: RepositoryBootstrap;
  runner: RunnerPool;
  settings: SettingsService;
  objects: ObjectStore;
  redactor: Redactor;
}) {
  const { holder, store, signals, workflows, translators, checker, bootstrap, settings } = o;
  return startHttpServer({
    holder,
    objects: o.objects,
    redactor: o.redactor,
    store,
    signals,
    workflows,
    translators,
    recheckRepositories: () => checker.checkAll(),
    settings,
    editor: new RepositoryEditor({
      settings,
      holder,
      store,
      tracker: o.tracker,
      codeHost: o.codeHost,
      env: process.env,
    }),
    bootstrap,
    codeHost: o.codeHost,
    runner: o.runner,
    env: process.env,
  });
}

async function main() {
  const config = loadConfig();
  const dockerProblems = dockerEndpointProblems(config, process.env, existsSync);
  if (dockerProblems.length) {
    for (const p of dockerProblems) log('main', p);
    process.exit(1);
  }
  const holder = new ConfigHolder(config);
  const tokens = new GitHubTokens();
  logStart(config, tokens);

  const store = await connectStore(config);

  const redactor = new Redactor(config.secretEnvNames);
  if (config.runLogs.store === 'azure-blob') log('main', '`runLogs` is an old setting. Use `storage` in factory.yaml.');
  const objects = await openObjectStore(config, process.env, redactor).catch(async (err) => {
    log('main', errorMessage(err));
    await store.close();
    process.exit(1);
  });
  const access = new GitHubAccess(() => holder.current().github.write, tokens);
  const tracker = new RepoTracker(new GitHubTracker(access), new JiraTracker(new JiraClient(config.github.write)));
  const codeHost = new GitHubCodeHost(access);
  logAgents(config);
  const pullRequests = selectPullRequestSource(
    new SimulatedPullRequestSource(store),
    new GitHubPullRequestSource(codeHost),
  );
  const mirror = new LocalGitMirror(config.dataDir, process.env, undefined, tokens, {
    records: store.savedBranches,
    objects,
  });
  await saveBranches({ dataDir: config.dataDir, mirror, branches: store.savedBranches, objects }).catch(async (err) => {
    log('main', redactor.redact(`Cannot save the task branches: ${errorMessage(err)}`));
    await store.close();
    process.exit(1);
  });
  const { runners, pool, stoppedAtStart } = await startRunners({ config, holder, store });
  const prompts = await PromptService.create();
  const translators = liveTranslators(holder, localCliTools(holder, store));
  const agents = createAgents(config, holder, prompts);

  await importRunLogs({ dataDir: config.dataDir, store, redactor }).catch(async (err) => {
    log('main', redactor.redact(`Cannot move the run logs to the database: ${errorMessage(err)}`));
    await store.close();
    process.exit(1);
  });
  const detached = await markDetachedRuns({ store, pool });
  await removeOrphanWorkspaces(runners, stoppedAtStart, detached);
  await uploadLocalFiles({ dataDir: config.dataDir, objects, redactor }).catch((err) =>
    log('main', redactor.redact(`Cannot upload the local files: ${errorMessage(err)}`)),
  );
  await closeLogsWithNoEnd({ store, redactor });
  const archive = new RunLogArchive(store, objects, redactor);
  const stopUploads = archive.schedule();
  scheduleDetachedExpiry({ store, pool, redactor, archive }, config.reconnectSeconds);
  scheduleScreenshotCleanup(objects, store, () => holder.current().screenshots.keepDays);

  const { connection, temporal } = await connectTemporal(config);
  const worker = await createWorker(config, holder, {
    store,
    tracker,
    codeHost,
    pullRequests,
    mirror,
    pool,
    agents,
    redactor,
    objects,
    archive,
    translators,
  });

  const workflows = createWorkflowStarter(temporal, () => holder.current().temporal.taskQueue);
  const signals = createWorkflowSignals(temporal);
  const intake = new IssueIntake({ store, tracker, codeHost, workflows, signals });
  const follower = new PrFollower(holder, store, tracker, pullRequests, signals);
  const poller = new Poller(holder, store, intake, follower);
  const checker = new RepoChecker({ holder, store, tracker, codeHost, agentNames: () => Object.keys(agents) });
  const settings = new SettingsService({
    holder,
    path: configFilePath(process.env),
    readOnly: process.env.FACTORY_CONFIG_READONLY === 'true',
  });
  await settings.rememberFile();
  const http = await startHttp({
    settings,
    holder,
    store,
    signals,
    workflows,
    translators,
    checker,
    tracker,
    codeHost,
    bootstrap: new RepositoryBootstrap(codeHost),
    runner: pool,
    objects,
    redactor,
  });

  const notifier = new Notifier({ holder, store, sender: new SmtpMailSender(holder, process.env) });
  await notifier.start(http.changes);

  const stopListeners = startListeners({ holder, store, checker, tokens, pool, redactor, runners });
  checker.start();
  poller.start();
  const stopWatch = startReloadTimer(
    holder,
    (c) => c.configWatchSeconds,
    () => void settings.checkFile(),
  );

  log('main', 'The factory is ready.');
  await worker.run();

  log('main', 'Stopping.');
  stopUploads();
  stopListeners();
  stopWatch();
  await notifier.stop();
  poller.stop();
  checker.stop();
  await http.close();
  await connection.close();
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
