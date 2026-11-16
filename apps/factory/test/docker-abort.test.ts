/** A unit test of the abort guards of DockerRunner with a fake "docker" program. It does not need Docker. */
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerRunner } from '../src/runner/docker';
import { AbortError } from '../src/util';

let dir: string;
function setup() {
  dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'docker'), '#!/bin/sh\necho "$*" >> "$(dirname "$0")/log"\nexit 3\n');
  chmodSync(join(dir, 'docker'), 0o755);
  return new DockerRunner('test', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` });
}
const log = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []);
const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };
const aborted = () => {
  const ac = new AbortController();
  ac.abort();
  return ac.signal;
};

describe('DockerRunner with an aborted signal', () => {
  it('exec rejects with AbortError and starts no docker process', async () => {
    const r = setup();
    const p = r.exec(ws, ['true'], { signal: aborted() });
    await expect(p).rejects.toBeInstanceOf(AbortError);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(log()).toEqual([]);
  });

  it('call rejects with AbortError and starts no docker process', async () => {
    const r = setup();
    const call = (r as unknown as { call: (a: string[], o: { signal: AbortSignal }) => Promise<unknown> }).call;
    await expect(call.call(r, ['ps'], { signal: aborted() })).rejects.toBeInstanceOf(AbortError);
    expect(log()).toEqual([]);
  });

  it('exec with a signal that is not aborted runs the command', async () => {
    const r = setup();
    const res = await r.exec(ws, ['true'], { signal: new AbortController().signal });
    expect(res.exitCode).toBe(3);
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatch(/^exec /);
  });
});
