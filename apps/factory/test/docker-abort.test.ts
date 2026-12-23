import { describe, expect, it } from 'vitest';
import { AbortError } from '../src/util';
import { scriptedDocker } from './helpers/fake-docker';

const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };

describe('DockerRunner with an aborted signal', () => {
  it('exec rejects with AbortError and starts no docker process', async () => {
    const docker = scriptedDocker('exit 3');
    await expect(docker.runner.exec(ws, ['true'], { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(AbortError);
    expect(docker.calls()).toEqual([]);
  });

  it('copyIn rejects with AbortError and starts no docker process', async () => {
    const docker = scriptedDocker('exit 3');
    const files = { 'a.txt': new Uint8Array([1]) };
    await expect(docker.runner.copyIn(ws, files, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(AbortError);
    expect(docker.calls()).toEqual([]);
  });

  it('exec with a signal that is not aborted runs the command', async () => {
    const docker = scriptedDocker('exit 3');
    const r = await docker.runner.exec(ws, ['true'], { signal: new AbortController().signal });
    expect(r.exitCode).toBe(3);
    expect(docker.has('exec', ws.id, 'true')).toBe(true);
  });
});
