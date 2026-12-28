import { DockerRunner, type DockerRunnerOptions } from '../../src/runner/docker';
import { SimulatedRunner, type SimulatedRunnerOptions } from '../../src/runner/simulated';
import { DEFAULT_CONFIG } from './default-config';

interface Place {
  name?: string;
  host?: string;
  slots?: number;
}

const { pull, commandSeconds, setupMinutes } = DEFAULT_CONFIG.defaults.runner;
const setupSeconds = setupMinutes * 60;

export function dockerRunner({
  name = 'test',
  host = 'local',
  slots = 1,
  env,
  builds,
  ...limits
}: Place & Partial<DockerRunnerOptions> = {}): DockerRunner {
  return new DockerRunner(name, host, slots, {
    env,
    builds,
    pull: limits.pull ?? (pull as DockerRunnerOptions['pull']),
    commandSeconds: limits.commandSeconds ?? commandSeconds,
    setupSeconds: limits.setupSeconds ?? setupSeconds,
  });
}

export function simulatedRunner<R extends SimulatedRunner = SimulatedRunner>(
  { name = 'sim', host = 'local', slots = 1, responder, ...limits }: Place & Partial<SimulatedRunnerOptions> = {},
  Class: new (...args: ConstructorParameters<typeof SimulatedRunner>) => R = SimulatedRunner as never,
): R {
  return new Class(name, host, slots, { setupSeconds: limits.setupSeconds ?? setupSeconds, responder });
}
