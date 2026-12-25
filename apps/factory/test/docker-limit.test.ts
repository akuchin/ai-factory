import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/db/store';
import { RunnerPool } from '../src/runner/pool';
import { AbortError } from '../src/util';
import { type ScriptedDocker, scriptedDocker } from './helpers/fake-docker';

const COMMAND_SECONDS = 300;
const START_LIMIT_MS = 200_000;
const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };

const hangingDocker = () =>
  scriptedDocker('echo "no answer from the host" >&2\ntouch "$d/ready"\nexec sleep 60', {
    commandSeconds: COMMAND_SECONDS,
  });
const started = (docker: ScriptedDocker) =>
  vi.waitFor(
    () => {
      expect(docker.exists('ready')).toBe(true);
      expect(docker.alive()).toBe(true);
    },
    { timeout: 10_000 },
  );
const stopped = (docker: ScriptedDocker) => vi.waitFor(() => expect(docker.alive()).toBe(false), { timeout: 10_000 });
const errorOf = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe('DockerRunner time limit', () => {
  afterEach(() => vi.useRealTimers());

  it('stops a short command at the limit and tells the command and the stderr', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const docker = hangingDocker();
    const error = errorOf(docker.runner.remove(ws));
    await started(docker);
    await vi.advanceTimersByTimeAsync(COMMAND_SECONDS * 1000);
    await stopped(docker);
    expect(String(await error)).toMatch(/docker ps .*300 s.* test: no answer from the host/);
  });

  it('stops docker cp at an abort of the caller', async () => {
    const docker = hangingDocker();
    const controller = new AbortController();
    const error = errorOf(docker.runner.copyIn(ws, { 'a.txt': new Uint8Array([1]) }, { signal: controller.signal }));
    await started(docker);
    controller.abort();
    await stopped(docker);
    expect(await error).toBeInstanceOf(AbortError);
  });

  it('stops the health check when the pool gives up the wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const docker = hangingDocker();
    const provider = { state: async () => 'running', start: async () => undefined, stop: async () => undefined };
    const power = {
      provider: provider as never,
      idleMinutes: 10,
      pollMs: 100,
      startTimeoutMs: START_LIMIT_MS,
      stopTimeoutMs: 1000,
    };
    const pool = new RunnerPool(
      [docker.runner],
      { runners: { setRunnerBusy: async () => undefined } } as unknown as Store,
      {
        power: new Map([['test', power]]),
      },
    );
    const error = errorOf(pool.acquire(new AbortController().signal, () => undefined));
    await started(docker);
    await vi.advanceTimersByTimeAsync(START_LIMIT_MS);
    await stopped(docker);
    await vi.advanceTimersByTimeAsync(1000);
    expect(String(await error)).toMatch(/Cannot start the runner test/);
  });
});
