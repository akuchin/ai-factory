/** A unit test of DockerRunner.remove with a fake "docker" program. It does not need Docker. */
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerRunner } from '../src/runner/docker';

const SCRIPT = `#!/bin/sh
d="$(dirname "$0")"
echo "$*" >> "$d/log"
case "$1" in
  ps) cat "$d/ps.out" ;;
  network) [ "$2" = ls ] && cat "$d/net.out" ;;
  rm) if [ -f "$d/rm.err" ]; then cat "$d/rm.err" >&2; exit 1; fi ;;
esac
exit 0
`;

let dir: string;
function setup(ps: string, net = '', rmErr?: string) {
  dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'docker'), SCRIPT);
  chmodSync(join(dir, 'docker'), 0o755);
  writeFileSync(join(dir, 'ps.out'), ps);
  writeFileSync(join(dir, 'net.out'), net);
  if (rmErr) writeFileSync(join(dir, 'rm.err'), rmErr);
  return new DockerRunner('test', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` });
}
const log = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []);
const ws = { id: 'abc123', runner: 'test', runId: 'run-1' };
const LABEL = 'label=ai-factory.run=run-1';

describe('DockerRunner.remove', () => {
  it('sends ps and rm for a run with no Docker daemon', async () => {
    const r = setup('abc123\tbridge\n');
    await r.remove(ws);
    expect(log()).toEqual([
      `ps --all --filter ${LABEL} --format {{.ID}}\t{{.Networks}}`,
      'rm --force --volumes abc123',
    ]);
  });

  it('looks for the network when a container is on another network', async () => {
    const r = setup('ws1\tfactory-7-abcd1234\ndind1\tfactory-7-abcd1234\n', 'net1\n');
    await r.remove(ws);
    const l = log();
    expect(l).toHaveLength(4);
    expect(l[1]).toBe('rm --force --volumes ws1 dind1');
    expect(l[2]).toBe(`network ls --quiet --filter ${LABEL}`);
    expect(l[3]).toBe('network rm net1');
  });

  it('removes an orphan network with no container', async () => {
    const r = setup('', 'net1\n');
    await r.remove(ws);
    const l = log();
    expect(l).toHaveLength(3);
    expect(l[1]).toMatch(/^network ls/);
    expect(l[2]).toBe('network rm net1');
    expect(l.some((x) => x.startsWith('rm '))).toBe(false);
  });

  it('ignores "No such container" and throws on another rm error', async () => {
    await expect(setup('abc123\tbridge\n', '', 'Error: No such container: abc123').remove(ws)).resolves.toBeUndefined();
    await expect(setup('abc123\tbridge\n', '', 'Error: permission denied').remove(ws)).rejects.toThrow(
      /docker rm failed/,
    );
  });
});
