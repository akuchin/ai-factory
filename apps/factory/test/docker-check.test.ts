import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../src/runner/types';
import { runCheckDetailed } from '../src/temporal/check';
import { dockerReady } from './helpers/container-agent';
import { BASE_IMAGE } from './helpers/defaults';
import { dockerRunner } from './helpers/runners';

describe.skipIf(!dockerReady())('the check in a real container', () => {
  const runner = dockerRunner();
  const emit = () => undefined;
  const runId = randomUUID();
  let ws: Workspace | null = null;

  afterAll(async () => {
    if (ws) await runner.remove(ws);
  });

  const inContainer = (script: string) =>
    execFileSync('docker', ['exec', ws!.id, 'sh', '-c', script], { encoding: 'utf8' }).trim();

  const check = (script: string, signal = new AbortController().signal) =>
    runCheckDetailed(
      runner,
      ws!,
      { script: `#!/bin/sh\n${script}\n`, source: 'check.sh', maxSeconds: 120 },
      { baseSha: '', branch: 'b', round: 0, step: 'code', withPaths: [], signal, emit },
    );

  const slow = "trap '' TERM\ntimeout 100 sleep 100";

  const startSlowCheck = async () => {
    const abort = new AbortController();
    const done = check(slow, abort.signal).catch((err: Error) => err);
    await vi.waitFor(() => expect(inContainer('pgrep -x sleep -a')).toContain('sleep 100'), 30_000);
    return { abort, done };
  };

  it('survives a shutdown, stops before the next check, and ends with the container at Stop', async () => {
    ws = await runner.start({ taskId: 999_002, runId, image: BASE_IMAGE, env: {} }, emit);
    inContainer('mkdir -p /work/repo');
    await runner.execDetached(ws, ['sleep', '600'], { signal: new AbortController().signal });

    const first = await startSlowCheck();
    const sid = inContainer('cat /work/run/check.sid');
    first.abort.abort('shutdown');
    await first.done;
    expect(await runner.inspect(runId)).toMatchObject({ started: true });
    expect(inContainer(`ps -o args= -s ${sid}`)).toContain('sleep 100');

    const second = await check(`! ps -o stat= -s ${sid} | grep -qv '^ *Z'`);
    expect(second.passed).toBe(true);

    const third = await startSlowCheck();
    third.abort.abort('stop');
    await third.done;
    await vi.waitFor(async () => expect(await runner.inspect(runId)).toMatchObject({ started: false }), 30_000);
  }, 180_000);
});
