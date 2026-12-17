import { describe, expect, it } from 'vitest';
import { defaultResponder, type SimulatedResponder } from '../src/runner/simulated-responder';
import { SimulatedRunner } from '../src/runner/simulated';

const enc = new TextEncoder();
const files = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, enc.encode(v)]));
const CHECK = ['sh', '-c', 'cd /work/repo && exec /work/check/check.sh'];

describe('SimulatedRunner.lockTools', () => {
  it('gives a stable lock for each tool, with a checksum for each platform', async () => {
    const runner = new SimulatedRunner('sim', 'local', 1);
    const signal = new AbortController().signal;
    const a = await runner.lockTools('img', { java: 'zulu-21', node: '24' }, { signal });
    const b = await runner.lockTools('img', { java: 'zulu-21', node: '24' }, { signal });
    expect(a).toEqual(b);
    expect(a.map((l) => [l.tool, l.request, l.version])).toEqual([
      ['java', 'zulu-21', 'zulu-21'],
      ['node', '24', '24'],
    ]);
    expect(Object.keys(a[0]!.platforms)).toEqual(['linux-x64', 'linux-arm64']);
    expect(a[0]!.platforms['linux-x64']!.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a[0]!.platforms['linux-x64']!.checksum).not.toBe(a[0]!.platforms['linux-arm64']!.checksum);
  });
});

describe('SimulatedRunner', () => {
  it('uses the responder for the output of each command (R3, R4)', async () => {
    const seen: unknown[] = [];
    const responder: SimulatedResponder = (cmd, ws) => {
      seen.push([cmd, new TextDecoder().decode(ws.files.get('a.txt')), ws.env]);
      return { stdout: ['one', 'two'], exitCode: 3, durationMs: 0 };
    };
    const runner = new SimulatedRunner('sim', 'local', 1, responder);
    const ws = await runner.start({ taskId: 1, runId: 'r', image: 'x', env: {} }, () => undefined);
    await runner.copyIn(ws, { 'a.txt': enc.encode('hi') });
    const lines: string[] = [];
    const r = await runner.exec(ws, ['x', 'y'], {
      env: { K: 'v' },
      signal: new AbortController().signal,
      onStdout: (l) => lines.push(l),
    });
    expect(r.exitCode).toBe(3);
    expect(lines).toEqual(['one', 'two']);
    expect(seen).toEqual([[['x', 'y'], 'hi', { K: 'v' }]]);
  });

  it('has no writeFile and no readFile (R8)', () => {
    const runner = new SimulatedRunner('sim', 'local', 1);
    expect('writeFile' in runner).toBe(false);
    expect('readFile' in runner).toBe(false);
  });
});

describe('defaultResponder', () => {
  const ws = (f: Record<string, string>, env: Record<string, string> = {}) => ({ files: files(f), env });

  it('fails the check of sim:check in round 0 and passes it later (R5)', () => {
    const f = { 'check/check.sh': '#!/bin/sh', 'input/issue.md': 'sim:check' };
    expect(defaultResponder(CHECK, ws(f, { FACTORY_ROUND: '0' }))).toMatchObject({ exitCode: 1, durationMs: 1500 });
    expect(defaultResponder(CHECK, ws(f, { FACTORY_ROUND: '1' }))).toMatchObject({ exitCode: 0, durationMs: 1500 });
  });

  it('gives the content of a sim-exec file (R5)', () => {
    const out = { stdout: ['a'], exitCode: 2, durationMs: 5 };
    expect(defaultResponder(['sim-exec', 'sim/exec/1.json'], ws({ 'sim/exec/1.json': JSON.stringify(out) }))).toEqual(
      out,
    );
  });

  it('echoes any other command (R5)', () => {
    expect(defaultResponder(['ls', '-l'], ws({}))).toEqual({ stdout: ['$ ls -l'], exitCode: 0, durationMs: 200 });
  });
});
