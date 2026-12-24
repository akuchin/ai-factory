import { describe, expect, it } from 'vitest';
import { parseToolsEnv, toolsToml } from '../src/runner/docker-tools';
import { lockFileText } from '../src/runner/tool-lock-file';
import type { ToolLock, WorkspaceSpec } from '../src/runner/types';
import { flagValues, scriptedDocker } from './helpers/fake-docker';

const LOCKS: ToolLock[] = [
  {
    tool: 'java',
    request: 'zulu-21',
    version: '21.54.201.0',
    backend: 'core:java',
    platforms: {
      'linux-x64': { url: 'u1', checksum: 'sha256:aaa' },
      'linux-arm64': { url: 'u2', checksum: 'sha256:bbb' },
    },
    options: null,
  },
  {
    tool: 'aqua:anthropics/claude-code',
    request: '2.1.323',
    version: '2.1.323',
    backend: 'aqua:anthropics/claude-code',
    platforms: { 'linux-x64': { url: 'u3' } },
    options: null,
  },
];

const INSTALLER = `case "$*" in
  *printenv*) echo /usr/local/bin:/usr/bin:/bin ;;
  *FACTORY_TOOLS*)
    [ -f "$d/install.err" ] && { cat "$d/install.err" >&2; exit 1; }
    echo 'mise noise'
    echo '{"path":"/opt/mise/installs/java/21/bin:/opt/mise/installs/node/24/bin","platform":"linux-x64","env":{"JAVA_HOME":"/opt/mise/installs/java/21","MISE_SHELL":"sh","bad-key":"x"}}' ;;
  run*) echo abcdef1234567890 ;;
esac
exit 0`;

const setup = (files: Record<string, string> = {}) => scriptedDocker(INSTALLER, { files });
const emit = (() => undefined) as never;

const spec: WorkspaceSpec = {
  taskId: 7,
  runId: 'abcd1234-run',
  image: 'agent-img',
  env: {},
  vars: { GRADLE_USER_HOME: '/cache/gradle' },
  tools: {
    image: 'base-img',
    volume: 'factory-toolcache',
    tools: { java: 'zulu-21', 'aqua:anthropics/claude-code': '2.1.323' },
    lock: lockFileText(LOCKS),
    lockPage: 'https://factory.test/settings/tools',
  },
};

describe('DockerRunner tools', () => {
  it('installs the tools in a run volume and gives their paths to the agent container', async () => {
    const docker = setup();
    await docker.runner.start(spec, emit);
    const create = docker.find('volume', 'create');
    const volume = create.at(-1) ?? 'no volume';
    expect(flagValues(create, '--label')).toContain(`ai-factory.run=${spec.runId}`);
    const install = docker.find('run', 'base-img');
    expect(flagValues(install, '--volume')).toEqual(['factory-toolcache:/opt/mise', `${volume}:/out`]);
    expect(flagValues(install, '--user')).toEqual(['root']);
    expect(install.slice(-2)).toEqual(['java', 'aqua:anthropics/claude-code']);
    const agent = docker.find('run', '--detach', 'agent-img');
    expect(flagValues(agent, '--volume')).toEqual([`${volume}:/opt/mise`]);
    expect(agent).not.toContain('--user');
    const vars = flagValues(agent, '--env');
    expect(vars).toContain('GRADLE_USER_HOME=/cache/gradle');
    expect(vars).toContain('JAVA_HOME=/opt/mise/installs/java/21');
    expect(vars).toContain(
      'PATH=/opt/mise/installs/java/21/bin:/opt/mise/installs/node/24/bin:/usr/local/bin:/usr/bin:/bin',
    );
    expect(vars.filter((v) => /^(MISE_|bad-key)/.test(v))).toEqual([]);
  });

  it('gives the project files, the strict mode, and no global config to the installer', async () => {
    const docker = setup();
    await docker.runner.start(spec, emit);
    const vars = flagValues(docker.find('run', 'base-img'), '--env');
    expect(vars).toContain(`FACTORY_TOOLS=${toolsToml(spec.tools!.tools)}`);
    expect(vars).toContain(`FACTORY_TOOLS_LOCK=${spec.tools!.lock}`);
    expect(vars).toContain('MISE_LOCKED=1');
    expect(vars).toContain('MISE_TRUSTED_CONFIG_PATHS=/tmp/factory-tools');
    expect(vars.filter((v) => v.startsWith('MISE_GLOBAL_CONFIG_FILE'))).toEqual([]);
  });

  it('writes the exact version and the checksum of each tool to the run log', async () => {
    const docker = setup();
    const lines: string[] = [];
    await docker.runner.start(spec, ((_s: string, e: { text?: string }) => lines.push(e.text ?? '')) as never);
    expect(lines).toContain('Installed java 21.54.201.0 (sha256:aaa)');
    expect(lines).toContain('Installed aqua:anthropics/claude-code 2.1.323 (no checksum)');
    expect(lines.findIndex((l) => l.startsWith('Installed the tools in'))).toBeGreaterThan(
      lines.indexOf('Installed java 21.54.201.0 (sha256:aaa)'),
    );
  });

  it('refuses a spec with an empty lock', async () => {
    const docker = setup();
    await expect(docker.runner.start({ ...spec, tools: { ...spec.tools!, lock: '' } }, emit)).rejects.toThrow(
      /no lock/,
    );
  });

  it('reports each setup phase before the first docker command of the phase', async () => {
    const docker = setup();
    const before: [string, number][] = [];
    await docker.runner.start({ ...spec, docker: true }, emit, undefined, (phase) =>
      before.push([phase, docker.calls().length]),
    );
    const calls = docker.calls();
    const first = (...parts: string[]) => calls.findIndex((args) => parts.every((p) => args.includes(p)));
    expect(before.map(([phase]) => phase)).toEqual(['tools_install', 'docker_daemon', 'container']);
    const [tools, daemon, container] = before.map(([, count]) => count);
    expect(tools).toBeLessThanOrEqual(first('volume', 'create'));
    expect(daemon).toBeGreaterThan(first('volume', 'create'));
    expect(daemon).toBeLessThanOrEqual(first('run', '--privileged'));
    expect(container).toBeGreaterThan(first('run', '--privileged'));
    expect(container).toBeLessThanOrEqual(first('run', '--detach', 'agent-img'));
  });

  it('names the tool and the page when a checksum does not match', async () => {
    const docker = setup({
      'install.err': 'mise ERROR something\nmise ERROR Checksum mismatch for java: expected sha256:aaa\n',
    });
    await expect(docker.runner.start(spec, emit)).rejects.toThrow(
      'The tool java does not match its lock: mise ERROR Checksum mismatch for java: expected sha256:aaa. See https://factory.test/settings/tools.',
    );
  });

  it('lists all tools when the lock error names none, also for a missing lock entry', async () => {
    const docker = setup({ 'install.err': 'mise ERROR no lockfile entry found\n' });
    await expect(docker.runner.start(spec, emit)).rejects.toThrow(
      /The tool java, aqua:anthropics\/claude-code does not match its lock: mise ERROR no lockfile entry found\. See https/,
    );
  });

  it('gives no tool volume and no installer to a run with no tools', async () => {
    const docker = setup();
    await docker.runner.start({ ...spec, tools: undefined }, emit);
    expect(docker.has('volume', 'create')).toBe(false);
    expect(docker.has('base-img')).toBe(false);
    expect(flagValues(docker.find('run', 'agent-img'), '--volume')).toEqual([]);
  });

  it('fails the start with the last lines of the installer and removes the run', async () => {
    const docker = setup({ 'install.err': 'mise ERROR no such tool: jaav\n' });
    await expect(docker.runner.start(spec, emit)).rejects.toThrow(
      /Cannot install the tools \(exit code 1\): mise ERROR no such tool/,
    );
    expect(docker.has('volume', 'ls', `label=ai-factory.run=${spec.runId}`)).toBe(true);
    expect(docker.has('--detach')).toBe(false);
  });
});

describe('toolsToml', () => {
  it('quotes the names and the versions', () => {
    expect(toolsToml({ java: 'zulu-21', 'aqua:anthropics/claude-code': '2.1.323' })).toBe(
      '[tools]\n"java" = "zulu-21"\n"aqua:anthropics/claude-code" = "2.1.323"\n',
    );
  });
});

describe('parseToolsEnv', () => {
  it('puts the tool paths before the image path', () => {
    expect(parseToolsEnv('{"path":"/opt/mise/a/bin","env":{}}', '/usr/bin')).toEqual({
      PATH: '/opt/mise/a/bin:/usr/bin',
    });
  });

  it('refuses an output with no JSON', () => {
    expect(() => parseToolsEnv('oops', '/usr/bin')).toThrow(/no tool environment: oops/);
  });
});
