import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerRunner } from '../src/runner/docker';

const LOCK_OUTPUT = `lockfile_version = 5

[[tools.jq]]
version = "1.7.1"
backend = "aqua:jqlang/jq"
specifiers = ["1.7"]

[tools.jq."platforms.linux-x64"]
checksum = "sha256:aaa"
url = "https://example.test/jq-x64"
url_api = "https://api.example.test/1"

[tools.jq."platforms.linux-arm64"]
checksum = "sha256:bbb"
url = "https://example.test/jq-arm64"
`;

let dir: string;
function setup(exit = 0) {
  dir = mkdtempSync(join(tmpdir(), 'fake-docker-lock-'));
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/sh
d="$(dirname "$0")"
printf '%s\\n' "$*" | tr '\\n' ' ' >> "$d/log"
echo >> "$d/log"
cat "$d/out"
[ ${exit} -ne 0 ] && { echo 'mise ERROR boom' >&2; exit ${exit}; }
exit 0
`,
  );
  chmodSync(join(dir, 'docker'), 0o755);
  writeFileSync(join(dir, 'out'), LOCK_OUTPUT);
  return new DockerRunner('t', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` }, 'missing', 300);
}
const log = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : '');
const signal = new AbortController().signal;

describe('DockerRunner.lockTools', () => {
  it('runs mise lock in a short container with the tools in a variable and no mount', async () => {
    const r = setup();
    const locks = await r.lockTools('base-img', { jq: '1.7' }, { signal });
    const l = log();
    expect(l).toContain('run --rm');
    expect(l).toContain('--env FACTORY_TOOLS=[tools]');
    expect(l).toContain('mise lock --platform linux-x64,linux-arm64 $FACTORY_LOCK_FLAGS');
    expect(l).not.toContain('--volume');
    expect(l).not.toContain('--bump');
    expect(locks).toEqual([
      {
        tool: 'jq',
        request: '1.7',
        version: '1.7.1',
        backend: 'aqua:jqlang/jq',
        platforms: {
          'linux-x64': {
            checksum: 'sha256:aaa',
            url: 'https://example.test/jq-x64',
            url_api: 'https://api.example.test/1',
          },
          'linux-arm64': { checksum: 'sha256:bbb', url: 'https://example.test/jq-arm64' },
        },
        options: null,
      },
    ]);
  });

  it('adds --bump when asked', async () => {
    const r = setup();
    await r.lockTools('base-img', { jq: '1.7' }, { bump: true, signal });
    expect(log()).toContain('--env FACTORY_LOCK_FLAGS=--bump');
  });

  it('fails with the name of a tool that has no entry', async () => {
    const r = setup();
    await expect(r.lockTools('base-img', { jq: '1.7', node: '24' }, { signal })).rejects.toThrow(/tool node/);
  });

  it('fails with the last lines of stderr', async () => {
    const r = setup(3);
    await expect(r.lockTools('base-img', { jq: '1.7' }, { signal })).rejects.toThrow(/exit code 3\): mise ERROR boom/);
  });
});
