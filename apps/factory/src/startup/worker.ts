import { fileURLToPath } from 'node:url';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection, Runtime, Worker } from '@temporalio/worker';
import type { Config } from '../config';
import type { ConfigHolder } from '../config-holder';
import { createActivities } from '../temporal/activities';
import { retry } from '../util';

export async function connectTemporal(config: Config) {
  const connection = await retry('Temporal', () => Connection.connect({ address: config.temporalAddress }));
  const temporal = new Client({ connection, namespace: config.temporal.namespace });
  return { connection, temporal };
}

export async function createWorker(
  config: Config,
  holder: ConfigHolder,
  deps: Omit<Parameters<typeof createActivities>[0], 'config'>,
) {
  Runtime.install({ shutdownSignals: ['SIGINT', 'SIGTERM'] });
  const nativeConnection = await NativeConnection.connect({ address: config.temporalAddress });
  return Worker.create({
    connection: nativeConnection,
    namespace: config.temporal.namespace,
    taskQueue: config.temporal.taskQueue,
    workflowsPath: fileURLToPath(new URL('../temporal/workflows.ts', import.meta.url)),
    activities: createActivities({
      get config() {
        return holder.current();
      },
      ...deps,
    }),
    // Runs wait for a runner slot inside the activity, so this limit can be above the slot count.
    maxConcurrentActivityTaskExecutions: 50,
    shutdownGraceTime: '3 seconds',
    // "Stop" reaches a run with the next heartbeat. Send heartbeats each second, not each 12 seconds.
    maxHeartbeatThrottleInterval: '1 second',
    defaultHeartbeatThrottleInterval: '1 second',
  });
}
