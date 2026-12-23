import { describe, expect, it } from 'vitest';
import { flagValues, scriptedDocker } from './helpers/fake-docker';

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

const lockDocker = () => scriptedDocker('cat "$d/out"', { files: { out: LOCK_OUTPUT } });
const signal = new AbortController().signal;

describe('DockerRunner.lockTools', () => {
  it('runs mise lock in a short container with the tools in a variable and no mount', async () => {
    const docker = lockDocker();
    const locks = await docker.runner.lockTools('base-img', { jq: '1.7' }, { signal });
    const args = docker.find('run', 'base-img');
    expect(args).toContain('--rm');
    expect(args).not.toContain('--volume');
    expect(flagValues(args, '--env')).toContain('FACTORY_TOOLS=[tools]\n"jq" = "1.7"\n');
    expect(flagValues(args, '--env')).toContain('FACTORY_LOCK_FLAGS=');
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
    const docker = lockDocker();
    await docker.runner.lockTools('base-img', { jq: '1.7' }, { bump: true, signal });
    expect(flagValues(docker.find('run', 'base-img'), '--env')).toContain('FACTORY_LOCK_FLAGS=--bump');
  });

  it('fails with the name of a tool that has no entry', async () => {
    const tools = { jq: '1.7', node: '24' };
    await expect(lockDocker().runner.lockTools('base-img', tools, { signal })).rejects.toThrow(/tool node/);
  });

  it('fails with the last lines of stderr', async () => {
    const docker = scriptedDocker("echo 'mise ERROR boom' >&2\nexit 3");
    await expect(docker.runner.lockTools('base-img', { jq: '1.7' }, { signal })).rejects.toThrow(
      /exit code 3\): mise ERROR boom/,
    );
  });
});
