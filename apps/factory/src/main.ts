import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection, Runtime, Worker } from '@temporalio/worker';
import { ClaudeCodeAgent } from './agent/claude-code';
import { CopilotCliAgent } from './agent/copilot-cli';
import { SimulatedAgent } from './agent/simulated';
import type { Agent } from './agent/types';
import { type AgentId, type Config, loadConfig } from './config';
import { ConfigHolder, onRepositoriesReplaced, repositoryRows } from './config-holder';
import { migrate } from './db/migrations';
import { Store } from './db/store';
import { Redactor } from './events/log';
import { LocalGitMirror } from './git/mirror';
import { GitHubTokens } from './github/auth';
import { GitHubPullRequestSource, selectPullRequestSource } from './github/pr-source';
import { OctokitGitHubClient } from './github/github';
import { SimulatedPullRequestSource } from './github/simulated-pr';
import { liveTranslator } from './translation/select';
import { startHttpServer } from './http/server';
import { SettingsService } from './settings/service';
import { PromptService } from './prompts/service';
import { Poller } from './poller';
import { RepoChecker } from './repo-checker';
import { type PoweredRunner, RunnerPool } from './runner/pool';
import { createPowerProvider, type PowerState } from './runner/power';
import { DockerRunner } from './runner/docker';
import { RUNNER_TOUCH_MS } from './runner/liveness';
import { SimulatedRunner } from './runner/simulated';
import type { Runner } from './runner/types';
import { closeInterruptedLogs, createActivities } from './temporal/activities';
import { errorMessage, log } from './util';

async function retry<T>(what: string, fn: () => Promise<T>, attempts = 60): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      log('main', `${what} is not available (${errorMessage(err)}). Attempt ${i}/${attempts}.`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  const config = loadConfig();
  const holder = new ConfigHolder(config);
  log('main', `Repositories: ${config.repositories.map((r) => r.repo).join(', ')}`);
  const tokens = new GitHubTokens();
  for (const r of config.repositories) {
    const missing = tokens.missingEnv(r.auth);
    if (missing) log('main', `Warning: ${missing} is not set. ${r.repo} cannot be polled.`);
  }

  const store = Store.connect(config.databaseUrl);
  await retry('PostgreSQL', () => migrate(store.pool));
  await store.syncRepositories(repositoryRows(config));

  const redactor = new Redactor(config.secretEnvNames);
  const github = new OctokitGitHubClient(() => holder.current().github.write, tokens);
  const repoAgents = config.repositories.filter((r) => r.agent).map((r) => `${r.repo}: ${r.agent}`);
  log(
    'main',
    `Agent: ${config.agent}${repoAgents.length ? ` (${repoAgents.join(', ')})` : ''}. ` +
      `GitHub writes: ${config.github.write ? 'on' : 'off'}.`,
  );
  const pullRequests = selectPullRequestSource(
    new SimulatedPullRequestSource(store),
    new GitHubPullRequestSource(github),
  );
  const mirror = new LocalGitMirror(config.dataDir, process.env, undefined, tokens);
  const runners: Runner[] = config.runners.map((r) =>
    r.type === 'docker'
      ? new DockerRunner(r.name, r.host, r.slots, process.env, r.pull)
      : new SimulatedRunner(r.name, r.host, r.slots),
  );
  const power = new Map<string, PoweredRunner>();
  for (const r of config.runners) {
    if (r.power)
      power.set(r.name, {
        provider: createPowerProvider(r.power),
        idleMinutes: r.power.idleMinutes,
        pollMs: r.power.pollSeconds * 1000,
        startTimeoutMs: r.power.startMinutes * 60000,
        stopTimeoutMs: r.power.stopMinutes * 60000,
        vm: r.power.vm,
      });
  }
  // A VM that does not run would make each SSH call wait for a timeout.
  const vmState = new Map<string, PowerState>();
  for (const [name, p] of power) {
    try {
      vmState.set(name, await p.provider.state());
    } catch (err) {
      log('main', `Cannot read the state of the VM of runner ${name}: ${errorMessage(err)}`);
      vmState.set(name, 'stopped');
    }
  }
  const stoppedAtStart = (r: Runner) => vmState.has(r.name) && vmState.get(r.name) !== 'running';
  const readyAtStart: string[] = [];
  for (const r of runners) {
    if (stoppedAtStart(r)) {
      log(
        'main',
        `Runner ${r.name} (${r.type}, ${r.host}): the VM is ${vmState.get(r.name)}. The factory starts it when a run needs it.`,
      );
      continue;
    }
    const h = await r.health();
    log('main', `Runner ${r.name} (${r.type}, ${r.host}): ${h.ok ? 'ok' : 'not available'}. ${h.detail}`);
    if (h.ok && power.has(r.name)) readyAtStart.push(r.name);
  }
  const startPower = (name: string) => {
    if (!power.has(name)) return null;
    return readyAtStart.includes(name) ? 'ready' : 'stopped';
  };
  await store.syncRunners(
    runners.map((r) => ({ name: r.name, type: r.type, host: r.host, slots: r.slots, power: startPower(r.name) })),
  );
  // pg.Pool runs two queries on two connections, so unchained writes could commit in the wrong order.
  let powerWrites: Promise<void> = Promise.resolve();
  const labelsOf = (c: Config) => new Map(c.runners.map((r) => [r.name, r.labels]));
  const pool = new RunnerPool(runners, store, {
    labels: labelsOf(config),
    power,
    onPowerChange: (name, state, at) => {
      log('main', `Runner ${name}: power ${state}.`);
      powerWrites = powerWrites
        .then(() => store.setRunnerPower(name, state, at))
        .catch((err) => log('main', `Cannot save the power state of runner ${name}: ${errorMessage(err)}`));
    },
  });
  for (const name of readyAtStart) pool.initPower(name, 'ready');
  // A template with a variable that the catalog does not know stops the start of the factory.
  const prompts = await PromptService.create();
  const translator = liveTranslator(holder);
  const maxStories = () => holder.current().epicPlan.maxStories;
  const agents: Record<AgentId, Agent> = {
    simulated: new SimulatedAgent(config.simulation.stepSeconds),
    'claude-code': new ClaudeCodeAgent(() => holder.current().claude, prompts, maxStories),
    'copilot-cli': new CopilotCliAgent(() => holder.current().copilot, prompts, maxStories),
  };

  // This process runs no agent now. All "running" runs belong to a stopped process.
  const interrupted = await store.markAllInterrupted();
  if (interrupted.length) log('main', `Marked ${interrupted.length} runs as interrupted.`);
  closeInterruptedLogs(interrupted, redactor);
  for (const r of runners.filter((x) => !stoppedAtStart(x))) {
    try {
      const orphans = await r.listOrphans(new Set());
      for (const ws of orphans) await r.remove(ws);
      if (orphans.length) log('main', `Removed ${orphans.length} orphan workspaces on ${r.name}.`);
    } catch (err) {
      log('main', `Cannot remove the orphan workspaces on ${r.name}: ${errorMessage(err)}`);
    }
  }

  const connection = await retry('Temporal', () => Connection.connect({ address: config.temporalAddress }));
  const temporal = new Client({ connection, namespace: config.temporal.namespace });

  Runtime.install({ shutdownSignals: ['SIGINT', 'SIGTERM'] });
  const nativeConnection = await NativeConnection.connect({ address: config.temporalAddress });
  const worker = await Worker.create({
    connection: nativeConnection,
    namespace: config.temporal.namespace,
    taskQueue: config.temporal.taskQueue,
    workflowsPath: fileURLToPath(new URL('./temporal/workflows.ts', import.meta.url)),
    activities: createActivities({
      get config() {
        return holder.current();
      },
      store,
      github,
      pullRequests,
      mirror,
      pool,
      agents,
      redactor,
      translator,
    }),
    // Runs wait for a runner slot inside the activity, so this limit can be above the slot count.
    maxConcurrentActivityTaskExecutions: 50,
    shutdownGraceTime: '3 seconds',
    // "Stop" reaches a run with the next heartbeat. Send heartbeats each second, not each 12 seconds.
    maxHeartbeatThrottleInterval: '1 second',
    defaultHeartbeatThrottleInterval: '1 second',
  });

  const poller = new Poller(holder, store, github, pullRequests, temporal);
  const checker = new RepoChecker({ holder, store, github, agentNames: Object.keys(agents) });
  const settings = new SettingsService({ holder, path: resolve(process.env.FACTORY_CONFIG ?? 'factory.yaml') });
  const http = await startHttpServer({
    holder,
    store,
    temporal,
    translator,
    recheckRepositories: () => checker.checkAll(),
    settings,
    env: process.env,
  });

  const removeRepoListener = holder.onReplace((next, prev) =>
    onRepositoriesReplaced({ store, checker, tokens }, next, prev),
  );
  const removeLabelsListener = holder.onReplace((next, prev) => {
    pool.setLabels(labelsOf(next));
    const runnersChanged = !isDeepStrictEqual(labelsOf(next), labelsOf(prev));
    const reposChanged = !isDeepStrictEqual(
      next.repositories.map((r) => [r.repo, r.runsOn]),
      prev.repositories.map((r) => [r.repo, r.runsOn]),
    );
    if (!runnersChanged && !reposChanged) return;
    void store.notifyLabelsChanged().catch((err) => log('main', `Cannot send the label change: ${errorMessage(err)}`));
  });
  const removeRedactorListener = holder.onReplace((next) =>
    redactor.add(next.secretEnvNames.map((n) => process.env[n]).filter((v): v is string => typeof v === 'string')),
  );
  checker.start();
  const runnerTimer = setInterval(
    () => void store.touchRunners(runners.map((r) => r.name)).catch(() => undefined),
    RUNNER_TOUCH_MS,
  );
  poller.start();

  log('main', 'The factory is ready.');
  await worker.run();

  // The worker stops after SIGINT or SIGTERM.
  log('main', 'Stopping.');
  removeRepoListener();
  removeLabelsListener();
  removeRedactorListener();
  poller.stop();
  checker.stop();
  clearInterval(runnerTimer);
  await http.close();
  await connection.close();
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
