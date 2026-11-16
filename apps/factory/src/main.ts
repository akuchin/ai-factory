import { fileURLToPath } from 'node:url';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection, Runtime, Worker } from '@temporalio/worker';
import { ClaudeCodeAgent } from './agent/claude-code';
import { CopilotCliAgent } from './agent/copilot-cli';
import { SimulatedAgent } from './agent/simulated';
import type { Agent } from './agent/types';
import { agentFor, loadConfig } from './config';
import { migrate } from './db/migrations';
import { Store } from './db/store';
import { Redactor } from './events/log';
import { GitMirror } from './git/mirror';
import { GitHubClient } from './github/github';
import { startHttpServer } from './http/server';
import { buildPipeline, PipelineError } from './pipeline/load';
import { PromptService } from './prompts/service';
import { Poller } from './poller';
import { grantedSecrets } from './secrets';
import { RunnerPool } from './runner/pool';
import { DockerRunner } from './runner/docker';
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
  log('main', `Repositories: ${config.repositories.map((r) => r.repo).join(', ')}`);
  for (const r of config.repositories) {
    if (!process.env[r.tokenEnv]) log('main', `Warning: ${r.tokenEnv} is not set. ${r.repo} cannot be polled.`);
  }

  const store = Store.connect(config.databaseUrl);
  await retry('PostgreSQL', () => migrate(store.pool));
  await store.syncRepositories(config.repositories);

  const redactor = new Redactor(config.secretEnvNames);
  const github = new GitHubClient(config.github.write);
  const repoAgents = config.repositories.filter((r) => r.agent).map((r) => `${r.repo}: ${r.agent}`);
  log('main', `Agent: ${config.agent}${repoAgents.length ? ` (${repoAgents.join(', ')})` : ''}. GitHub writes: ${config.github.write ? 'on' : 'off'}.`);
  const mirror = new GitMirror(config.dataDir);
  const runners: Runner[] = config.runners.map((r) =>
    r.type === 'docker' ? new DockerRunner(r.name, r.host, r.slots) : new SimulatedRunner(r.name, r.host, r.slots),
  );
  for (const r of runners) {
    const h = await r.health();
    log('main', `Runner ${r.name} (${r.type}, ${r.host}): ${h.ok ? 'ok' : 'not available'}. ${h.detail}`);
  }
  await store.syncRunners(runners.map((r) => ({ name: r.name, type: r.type, host: r.host, slots: r.slots })));
  const pool = new RunnerPool(runners, store);
  // A template with a variable that the catalog does not know stops the start of the factory.
  const prompts = await PromptService.create();
  const agents: Record<string, Agent> = {
    simulated: new SimulatedAgent(config.simulation.stepSeconds),
    'claude-code': new ClaudeCodeAgent(config.claude, prompts),
    'copilot-cli': new CopilotCliAgent(config.copilot, prompts),
  };

  // This process runs no agent now. All "running" runs belong to a stopped process.
  const interrupted = await store.markAllInterrupted();
  if (interrupted.length) log('main', `Marked ${interrupted.length} runs as interrupted.`);
  closeInterruptedLogs(interrupted, redactor);
  for (const r of runners) {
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
    activities: createActivities({ config, store, github, mirror, pool, agents, redactor }),
    // Runs wait for a runner slot inside the activity, so this limit can be above the slot count.
    maxConcurrentActivityTaskExecutions: 50,
    shutdownGraceTime: '3 seconds',
    // "Stop" reaches a run with the next heartbeat. Send heartbeats each second, not each 12 seconds.
    maxHeartbeatThrottleInterval: '1 second',
    defaultHeartbeatThrottleInterval: '1 second',
  });

  const poller = new Poller(config, store, github, temporal);
  const checkRepositories = async () => {
    for (const r of config.repositories) {
      try {
        await store.setRepoChecks(
          r.repo,
          await github.check(r, async (text, read) => {
            try {
              await buildPipeline(text, { defaultAgent: agentFor(config, r), agents: Object.keys(agents), readFile: read, source: 'check', grantedSecrets: grantedSecrets(config, r) });
              return null;
            } catch (err) {
              if (err instanceof PipelineError) return err.message;
              throw err;
            }
          }, r.with),
        );
      } catch (err) {
        log('checks', `${r.repo}: ${errorMessage(err)}`);
      }
    }
  };
  const http = await startHttpServer({ config, store, temporal, recheckRepositories: checkRepositories });

  void checkRepositories();
  const checkTimer = setInterval(() => void checkRepositories(), config.checkIntervalSeconds * 1000);
  const runnerTimer = setInterval(() => void store.touchRunners(runners.map((r) => r.name)).catch(() => undefined), 10000);
  poller.start();

  log('main', 'The factory is ready.');
  await worker.run();

  // The worker stops after SIGINT or SIGTERM.
  log('main', 'Stopping.');
  poller.stop();
  clearInterval(checkTimer);
  clearInterval(runnerTimer);
  await http.close();
  await connection.close();
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
