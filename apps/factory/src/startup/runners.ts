import type { Config } from '../config';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { DiskGuard } from '../runner/disk-guard';
import { diskPlan } from '../runner/disk-plan';
import { DockerRunner } from '../runner/docker';
import { ImageBuilds } from '../runner/docker-image-build';
import { type PoweredRunner, RunnerPool } from '../runner/pool';
import { createPowerProvider, vmNameOf } from '../runner/power';
import type { PowerState } from '../runner/power-provider';
import { SimulatedRunner } from '../runner/simulated';
import type { Runner } from '../runner/types';
import { errorMessage, log } from '../util';

export const labelsOf = (c: Config) => new Map(c.runners.map((r) => [r.name, r.labels]));

function createRunners(config: Config): Runner[] {
  const builds = new ImageBuilds();
  return config.runners.map((r) =>
    r.type === 'docker'
      ? new DockerRunner(r.name, r.host, r.slots, {
          pull: r.pull,
          commandSeconds: r.commandSeconds,
          setupSeconds: r.setupMinutes * 60,
          builds,
        })
      : new SimulatedRunner(r.name, r.host, r.slots, { setupSeconds: r.setupMinutes * 60 }),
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
        vm: vmNameOf(r.power),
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
  const { config, holder, store } = o;
  const runners = createRunners(config);
  const power = createPowered(config);
  const vmState = await readVmStates(power);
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
  await store.runners.syncRunners(
    runners.map((r) => ({ name: r.name, type: r.type, host: r.host, slots: r.slots, power: startPower(r.name) })),
  );
  let diskWrites: Promise<void> = Promise.resolve();
  const disk = new DiskGuard({
    plan: () => diskPlan(holder.current()),
    limits: () => holder.current().runnerDisk,
    onChange: (host, state) => {
      diskWrites = diskWrites
        .then(() => store.runners.setHostDisk(host, state))
        .catch((err) => log('main', `Cannot save the disk space of ${host}: ${errorMessage(err)}`));
    },
  });
  let powerWrites: Promise<void> = Promise.resolve();
  const pool = new RunnerPool(runners, store, {
    labels: labelsOf(config),
    power,
    disk,
    onPowerChange: (name, state, at) => {
      log('main', `Runner ${name}: power ${state}.`);
      powerWrites = powerWrites
        .then(() => store.runners.setRunnerPower(name, state, at))
        .catch((err) => log('main', `Cannot save the power state of runner ${name}: ${errorMessage(err)}`));
    },
  });
  for (const name of readyAtStart) pool.initPower(name, 'ready');
  return { runners, pool, stoppedAtStart };
}
