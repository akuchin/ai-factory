import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockerCli } from '../src/runner/docker-cli';
import { AbortError } from '../src/util';
import { scriptedDocker } from './helpers/fake-docker';

const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };

afterEach(() => vi.restoreAllMocks());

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

describe('DockerRunner with an abort during exec', () => {
  const running = async (reason: string | undefined) => {
    const docker = scriptedDocker(
      'case "$1" in exec) touch "$(dirname "$0")/running"; exec sleep 30;; kill) touch "$(dirname "$0")/killed";; esac',
    );
    const abort = new AbortController();
    const done = docker.runner.exec(ws, ['true'], { signal: abort.signal }).catch((err: Error) => err);
    await vi.waitFor(() => expect(docker.exists('running')).toBe(true));
    const calls = vi.spyOn(DockerCli.prototype, 'call');
    abort.abort(reason);
    await done;
    return { docker, sent: calls.mock.calls.map(([args]) => args) };
  };

  it('ends only its client at a shutdown of the worker', async () => {
    const { sent } = await running('shutdown');
    expect(sent).not.toContainEqual(['kill', ws.id]);
  });

  it.each(['stop', 'time_limit', undefined])('kills the container at the reason %s', async (reason) => {
    const { docker } = await running(reason);
    await vi.waitFor(() => expect(docker.exists('killed')).toBe(true));
  });
});

describe('DockerRunner with a client that does not end', () => {
  const stubborn =
    'case "$1" in exec) echo $$ > "$(dirname "$0")/exec.pid"; trap "" TERM; sleep 30 & wait; sleep 30;; esac';

  it('kills the client after the grace time and returns, also with an open output of a child', async () => {
    const docker = scriptedDocker(stubborn);
    const abort = new AbortController();
    const running = docker.runner.exec(ws, ['true'], { signal: abort.signal }).catch((err: Error) => err);
    await vi.waitFor(() => expect(docker.exists('exec.pid')).toBe(true));
    abort.abort();
    await running;
    const pid = Number(readFileSync(join(String(docker.env.PATH).split(':')[0]!, 'exec.pid'), 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  }, 20_000);

  it('returns from a failed start when the removal does not end', async () => {
    const limit = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => limit(200));
    const docker = scriptedDocker('case "$1" in ps) exec sleep 30;; *) echo boom >&2; exit 1;; esac');
    const warnings: string[] = [];
    const spec = { taskId: 1, runId: 'run-1', image: 'img', env: {} };
    await expect(
      docker.runner.start(spec, (_source, body) => {
        if (body.type === 'log' && body.level === 'warn') warnings.push(body.text);
      }),
    ).rejects.toThrow('Cannot start the container: boom');
    expect(warnings).toEqual([expect.stringContaining('did not end in its time limit')]);
  }, 20_000);
});
