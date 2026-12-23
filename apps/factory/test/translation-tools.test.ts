import { describe, expect, it } from 'vitest';
import type { StoredToolLock } from '../src/db/tool-locks';
import { localCliTools, toolArgs } from '../src/translation/cli/tools';
import { flagValues, scriptedDocker } from './helpers/fake-docker';

const CLI = { cli: '1.2.3' };
const LOCK = {
  tool: 'cli',
  request: '1.2.3',
  version: '1.2.3',
  backend: 'aqua:x/cli',
  platforms: { 'linux-x64': { url: 'u', checksum: 'sha256:abc' } },
  options: null,
} as unknown as StoredToolLock;

const INSTALLER = `case "$*" in
  *"base-img PATH") echo /usr/bin ;;
  *installer-img*) echo '{"path":"/opt/mise/cli/bin","platform":"linux-x64","env":{}}' ;;
esac
exit 0`;

function setup(script: string, maxSeconds = 60) {
  const docker = scriptedDocker(script);
  const config = {
    toolcache: { image: 'installer-img', volume: 'cache' },
    publicUrl: 'https://factory.test',
    translation: { maxSeconds },
  };
  const store = { toolLocks: { currentToolLocks: async () => [LOCK], insertToolLocks: async () => undefined } };
  return { docker, tools: localCliTools({ current: () => config as never }, store, docker.env) };
}

describe('the CLI of the translator', () => {
  it('comes from the tool cache through a volume with the label of the translation', async () => {
    const { docker, tools } = setup(INSTALLER);
    const installed = await tools.install('translate-1', 'base-img', CLI);
    const create = docker.find('volume', 'create');
    expect(flagValues(create, '--label')).toEqual(['ai-factory.run=translate-1']);
    expect(create.at(-1)).toBe(installed.volume);
    expect(flagValues(docker.find('run', 'installer-img'), '--volume')).toEqual([
      'cache:/opt/mise',
      `${installed.volume}:/out`,
    ]);
    const args = toolArgs(installed);
    expect(flagValues(args, '--volume')).toEqual([`${installed.volume}:/opt/mise`]);
    expect(flagValues(args, '--env')).toEqual(['PATH=/opt/mise/cli/bin:/usr/bin']);
  });

  it('stops an installation that takes longer than the limit of the translation', async () => {
    const { tools } = setup('exec sleep 60', 1);
    await expect(tools.install('translate-1', 'base-img', CLI)).rejects.toThrow('took more than 1 seconds');
  });
});
