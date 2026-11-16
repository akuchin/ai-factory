/** Unit tests of DockerRunner.start with a fake "docker" program. They do not need Docker. */
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerRunner } from '../src/runner/docker';

// Behavior files in the folder: <cmd>.code (exit code), <cmd>.err (stderr), <cmd>.out (stdout).
const SCRIPT = `#!/bin/sh
d="$(dirname "$0")"
echo "$*" >> "$d/log"
c="$1"
[ -f "$d/$c.out" ] && cat "$d/$c.out"
[ -f "$d/$c.err" ] && cat "$d/$c.err" >&2
[ -f "$d/$c.code" ] && exit "$(cat "$d/$c.code")"
exit 0
`;

let dir: string;
function setup(files: Record<string, string>) {
  dir = mkdtempSync(join(tmpdir(), 'fake-docker-start-'));
  writeFileSync(join(dir, 'docker'), SCRIPT);
  chmodSync(join(dir, 'docker'), 0o755);
  for (const [k, v] of Object.entries(files)) writeFileSync(join(dir, k), v);
  return new DockerRunner('test', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` });
}
const log = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []);
const spec = (docker = false) => ({ taskId: 1, runId: 'run-1', image: 'img', env: {}, docker });
function events() {
  const list: { level?: string; text?: string }[] = [];
  return { list, emit: ((_: string, e: { level?: string; text?: string }) => void list.push(e)) as never };
}

describe('DockerRunner.start', () => {
  it('T6: a failed docker run removes the run without a sidecar', async () => {
    const r = setup({ 'run.code': '125', 'run.err': 'boom', 'ps.out': 'abc123\tbridge\n' });
    await expect(r.start(spec(), events().emit)).rejects.toThrow(/Cannot start the container: boom/);
    const l = log();
    expect(l).toContain('ps --all --filter label=ai-factory.run=run-1 --format {{.ID}}\t{{.Networks}}');
    expect(l).toContain('rm --force --volumes abc123');
  });

  it('T7: a cleanup error does not hide the start error', async () => {
    const r = setup({ 'run.code': '125', 'run.err': 'boom', 'ps.code': '1', 'ps.err': 'ps broke' });
    const ev = events();
    await expect(r.start(spec(), ev.emit)).rejects.toThrow(/Cannot start the container/);
    expect(ev.list.some((e) => e.level === 'warn' && /ps broke/.test(e.text ?? ''))).toBe(true);
  });

  it('T8: an aborted signal starts no docker command', async () => {
    const r = setup({});
    const c = new AbortController();
    c.abort();
    await expect(r.start(spec(), events().emit, c.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(log()).toEqual([]);
  });

  it('T9: a cancel ends the sidecar wait and removes the run', async () => {
    const r = setup({ 'exec.code': '1', 'inspect.out': 'true\n' });
    const c = new AbortController();
    const t = Date.now();
    const p = r.start(spec(true), events().emit, c.signal);
    setTimeout(() => c.abort(), 300);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t).toBeLessThan(2000);
    expect(log().some((x) => x.startsWith('ps '))).toBe(true);
  });

  it('T10: a stopped sidecar fails at once', async () => {
    const r = setup({ 'exec.code': '1', 'inspect.out': 'false\n' });
    const t = Date.now();
    await expect(r.start(spec(true), events().emit)).rejects.toThrow(/stopped before it was ready/);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(log().some((x) => x.startsWith('ps '))).toBe(true);
  });

  it('T11: a successful start with a sidecar returns the workspace', async () => {
    const r = setup({ 'run.out': 'abcdef1234567890\n' });
    const ws = await r.start(spec(true), events().emit, new AbortController().signal);
    expect(ws).toEqual({ id: 'abcdef123456', runner: 'test', runId: 'run-1' });
  });
});
