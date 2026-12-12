import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Store } from '../src/db/store';
import { DockerRunner } from '../src/runner/docker';
import { RunnerPool } from '../src/runner/pool';
import { AbortError } from '../src/util';

const SLEEPING_DOCKER =
  '#!/bin/sh\necho $$ > "$(dirname "$0")/pid"\necho "no answer from the host" >&2\nexec sleep 30\n';

function setup(commandSeconds: number) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'docker'), SLEEPING_DOCKER);
  chmodSync(join(dir, 'docker'), 0o755);
  const runner = new DockerRunner(
    'test',
    'local',
    1,
    { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    'missing',
    commandSeconds,
  );
  const alive = () => {
    try {
      process.kill(Number(readFileSync(join(dir, 'pid'), 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  };
  return { runner, alive };
}

const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('DockerRunner time limit', () => {
  it('R27: stops a short command at the limit and tells the command and the stderr', async () => {
    const { runner, alive } = setup(1);
    const started = Date.now();
    await expect(runner.remove(ws)).rejects.toThrow(
      'docker ps --all did not end in 1 s on runner test: no answer from the host',
    );
    expect(Date.now() - started).toBeLessThan(5000);
    await sleep(200);
    expect(alive()).toBe(false);
  });

  it('R28: stops docker cp at an abort of the caller', async () => {
    const { runner, alive } = setup(300);
    const controller = new AbortController();
    const copy = runner.copyIn(ws, { 'a.txt': new Uint8Array([1]) }, { signal: controller.signal });
    await sleep(300);
    controller.abort();
    await expect(copy).rejects.toBeInstanceOf(AbortError);
    await sleep(200);
    expect(alive()).toBe(false);
  });

  it('R29: stops the health check when the pool gives up the wait', async () => {
    const { runner, alive } = setup(300);
    const provider = { state: async () => 'running', start: async () => undefined, stop: async () => undefined };
    const pool = new RunnerPool([runner], { setRunnerBusy: async () => undefined } as unknown as Store, {
      power: new Map([
        [
          'test',
          { provider: provider as never, idleMinutes: 10, pollMs: 100, startTimeoutMs: 1000, stopTimeoutMs: 1000 },
        ],
      ]),
    });
    pool.initPower('test', 'stopped');
    await expect(pool.acquire(new AbortController().signal, () => undefined)).rejects.toThrow(
      /Cannot start the runner/,
    );
    await sleep(200);
    expect(alive()).toBe(false);
  });
});
