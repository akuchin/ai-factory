import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Client } from '@temporalio/client';
import { ClaudeCodeAgent } from './agent/claude-code';
import { CopilotCliAgent } from './agent/copilot-cli';
import { OpenCodeAgent } from './agent/opencode';
import { SimulatedAgent } from './agent/simulated';
import type { Agent } from './agent/types';
import { type AgentId, type Config, loadConfig } from './config';
import { ConfigHolder, repositoryRows } from './config-holder';
import { Store } from './db/store';
import { Redactor } from './events/log';
import { makeRunLogStore, type RunLogStore } from './events/run-log-store';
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
import type { CodeHost } from './github/code-host';
import { SimulatedPullRequestSource } from './github/simulated-pr';
import { liveTranslator } from './translation/select';
import type { Translator } from './translation/types';
import { startHttpServer } from './http/server';
import { SmtpMailSender } from './notifications/mail-sender';
import { Notifier } from './notifications/notifier';
import { RepositoryEditor } from './settings/repository-editor';
import { SettingsService } from './settings/service';
import { PromptService } from './prompts/service';
import { Poller } from './poller';
import { startReloadTimer } from './reload-timer';
import { RepoChecker } from './repo-checker';
import {
  archiveFinishedLogs,
  markDetachedRuns,
  removeOrphanWorkspaces,
  scheduleDetachedExpiry,
} from './startup/cleanup';
import { dockerEndpointProblems } from './startup/docker-endpoint';
import { startListeners } from './startup/listeners';
import type { RunnerPool } from './runner/pool';
import { startRunners } from './startup/runners';
import { prepareStore } from './startup/store';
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
  await store.syncRepositories(repositoryRows(config));
  return store;
}

function createAgents(config: Config, holder: ConfigHolder, prompts: PromptService): Record<AgentId, Agent> {
  const maxStories = () => holder.current().epicPlan.maxStories;
  return {
    simulated: new SimulatedAgent(config.simulation.stepSeconds),
    'claude-code': new ClaudeCodeAgent(() => holder.current().claude, prompts, maxStories),
    'copilot-cli': new CopilotCliAgent(() => holder.current().copilot, prompts, maxStories),
    opencode: new OpenCodeAgent(() => holder.current().opencode, prompts, maxStories),
  };
}

function startHttp(o: {
  holder: ConfigHolder;
  store: Store;
  temporal: Client;
  translator: Translator | null;
  checker: RepoChecker;
  tracker: Tracker;
  codeHost: CodeHost;
  agentNames: string[];
  bootstrap: RepositoryBootstrap;
  runner: RunnerPool;
  settings: SettingsService;
  runLogs: RunLogStore;
  redactor: Redactor;
}) {
  const { holder, store, temporal, translator, checker, bootstrap, settings } = o;
  return startHttpServer({
    holder,
    runLogs: o.runLogs,
    redactor: o.redactor,
    store,
    temporal,
    translator,
    recheckRepositories: () => checker.checkAll(),
    settings,
    editor: new RepositoryEditor({
      settings,
      holder,
      store,
      tracker: o.tracker,
      codeHost: o.codeHost,
      agentNames: o.agentNames,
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
  const runLogs = makeRunLogStore(config, process.env);
  const access = new GitHubAccess(() => holder.current().github.write, tokens);
  const tracker = new RepoTracker(new GitHubTracker(access), new JiraTracker(new JiraClient(config.github.write)));
  const codeHost = new GitHubCodeHost(access);
  logAgents(config);
  const pullRequests = selectPullRequestSource(
    new SimulatedPullRequestSource(store),
    new GitHubPullRequestSource(codeHost),
  );
  const mirror = new LocalGitMirror(config.dataDir, process.env, undefined, tokens);
  const { runners, pool, stoppedAtStart } = await startRunners({ config, holder, store });
  const prompts = await PromptService.create();
  const translator = liveTranslator(holder);
  const agents = createAgents(config, holder, prompts);

  const detached = await markDetachedRuns({ store, pool });
  await removeOrphanWorkspaces(runners, stoppedAtStart, detached);
  scheduleDetachedExpiry({ store, pool, redactor, runLogs }, config.reconnectSeconds);
  void archiveFinishedLogs({ dataDir: config.dataDir, runLogs, redactor }).catch((err) =>
    log('main', `Cannot upload the run logs that stayed: ${errorMessage(err)}`),
  );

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
    runLogs,
    translator,
  });

  const poller = new Poller(holder, store, tracker, pullRequests, temporal, codeHost);
  const checker = new RepoChecker({ holder, store, tracker, codeHost, agentNames: Object.keys(agents) });
  const settings = new SettingsService({
    holder,
    path: resolve(process.env.FACTORY_CONFIG ?? 'factory.yaml'),
    readOnly: process.env.FACTORY_CONFIG_READONLY === 'true',
  });
  await settings.rememberFile();
  const http = await startHttp({
    settings,
    holder,
    store,
    temporal,
    translator,
    checker,
    tracker,
    codeHost,
    agentNames: Object.keys(agents),
    bootstrap: new RepositoryBootstrap(codeHost),
    runner: pool,
    runLogs,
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
