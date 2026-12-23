import { describe, expect, it } from 'vitest';
import { type DockerObjects, statefulDocker } from './helpers/fake-docker';

const run = 'run-1';
const other = 'run-2';
const ws = { id: 'ws1', runner: 'test', runId: run };
const otherRun = {
  containers: { ws2: { run: other, networks: ['net2'], volumes: ['tools2'] } },
  networks: { net2: { run: other } },
  volumes: { tools2: { run: other } },
};

const cases: [string, DockerObjects][] = [
  ['the container of a run with no Docker daemon', { containers: { ws1: { run } } }],
  [
    'the network after the containers that use it',
    {
      containers: { ws1: { run, networks: ['net1'] }, dind1: { run, networks: ['net1'] } },
      networks: { net1: { run } },
    },
  ],
  ['an orphan network with no container', { networks: { net1: { run } } }],
  [
    'the tool volume after the containers that use it',
    { containers: { ws1: { run, volumes: ['tools1'] }, installer1: { run } }, volumes: { tools1: { run } } },
  ],
];

describe('DockerRunner.remove', () => {
  it.each(cases)('removes %s, and nothing of another run', async (_name, own) => {
    const docker = statefulDocker({
      containers: { ...otherRun.containers, ...own.containers },
      networks: { ...otherRun.networks, ...own.networks },
      volumes: { ...otherRun.volumes, ...own.volumes },
    });
    await docker.runner.remove(ws);
    expect(docker.left()).toEqual(['net2', 'tools2', 'ws2']);
  });

  it('ignores "No such container" and throws on another rm error', async () => {
    const containers = { ws1: { run } };
    const gone = statefulDocker({ containers }, 'Error: No such container: ws1');
    await expect(gone.runner.remove(ws)).resolves.toBeUndefined();
    const denied = statefulDocker({ containers }, 'Error: permission denied');
    await expect(denied.runner.remove(ws)).rejects.toThrow(/permission denied/);
  });
});
