import type { Config } from '../config';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { DockerRunner } from '../runner/docker';
import { checkRunner } from '../runner/liveness';
import { type PoweredRunner, RunnerPool } from '../runner/pool';
import { createPowerProvider } from '../runner/power';
import type { PowerState } from '../runner/power-provider';
import { SimulatedRunner } from '../runner/simulated';
import type { Runner } from '../runner/types';
import { errorMessage, log } from '../util';

export const labelsOf = (c: Config) => new Map(c.runners.map((r) => [r.name, r.labels]));

function createRunners(config: Config): Runner[] {
  return config.runners.map((r) =>
    r.type === 'docker'
      ? new DockerRunner(r.name, r.host, r.slots, process.env, r.pull, r.commandSeconds, r.memory)
      : new SimulatedRunner(r.name, r.host, r.slots),
  );
}

function createPowered(config: Config): Map<string, PoweredRunner> {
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
  return power;
}

async function readVmStates(power: Map<string, PoweredRunner>): Promise<Map<string, PowerState>> {
  const vmState = new Map<string, PowerState>();
  for (const [name, p] of power) {
    try {
      vmState.set(name, await p.provider.state());
    } catch (err) {
      log('main', `Cannot read the state of the VM of runner ${name}: ${errorMessage(err)}`);
      vmState.set(name, 'stopped');
    }
  }
  return vmState;
}

export async function startRunners(o: { config: Config; holder: ConfigHolder; store: Store }) {
  const { config, store } = o;
  const runners = createRunners(config);
  const power = createPowered(config);
  const vmState = await readVmStates(power);
  const stoppedAtStart = (r: Runner) => vmState.has(r.name) && vmState.get(r.name) !== 'running';
  const readyAtStart: string[] = [];
  const silentAtStart = new Set<string>();
  for (const r of runners) {
    if (stoppedAtStart(r)) {
      log(
        'main',
        `Runner ${r.name} (${r.type}, ${r.host}): the VM is ${vmState.get(r.name)}. The factory starts it when a run needs it.`,
      );
      continue;
    }
    const h = await checkRunner(r);
    log('main', `Runner ${r.name} (${r.type}, ${r.host}): ${h.ok ? 'ok' : 'not available'}. ${h.detail}`);
    if (!h.ok) silentAtStart.add(r.name);
    if (h.ok && power.has(r.name)) readyAtStart.push(r.name);
  }
  const startPower = (name: string) => {
    if (!power.has(name)) return null;
    return readyAtStart.includes(name) ? 'ready' : 'stopped';
  };
  await store.syncRunners(
    runners.map((r) => ({
      name: r.name,
      type: r.type,
      host: r.host,
      slots: r.slots,
      power: startPower(r.name),
      seen: !silentAtStart.has(r.name),
    })),
  );
  let powerWrites: Promise<void> = Promise.resolve();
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
  return { runners, pool, stoppedAtStart };
}
