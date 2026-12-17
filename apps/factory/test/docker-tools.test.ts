import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerRunner, parseToolsEnv, toolsToml } from '../src/runner/docker';
import { lockFileText } from '../src/runner/tool-lock-file';
import type { ToolLock, WorkspaceSpec } from '../src/runner/types';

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

const SCRIPT = `#!/bin/sh
d="$(dirname "$0")"
printf '%s\\n' "$*" | tr '\\n' ' ' >> "$d/log"
echo >> "$d/log"
case "$*" in
  *printenv*) echo /usr/local/bin:/usr/bin:/bin ;;
  *FACTORY_TOOLS*)
    [ -f "$d/install.err" ] && { cat "$d/install.err" >&2; exit 1; }
    echo 'mise noise'
    echo '{"path":"/opt/mise/installs/java/21/bin:/opt/mise/installs/node/24/bin","platform":"linux-x64","env":{"JAVA_HOME":"/opt/mise/installs/java/21","MISE_SHELL":"sh","bad-key":"x"}}' ;;
  run*) echo abcdef1234567890 ;;
esac
exit 0
`;

let dir: string;
function setup(files: Record<string, string> = {}) {
  dir = mkdtempSync(join(tmpdir(), 'fake-docker-tools-'));
  writeFileSync(join(dir, 'docker'), SCRIPT);
  chmodSync(join(dir, 'docker'), 0o755);
  for (const [k, v] of Object.entries(files)) writeFileSync(join(dir, k), v);
  return new DockerRunner('test', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` }, 'missing', 300);
}
const log = () =>
  existsSync(join(dir, 'log'))
    ? readFileSync(join(dir, 'log'), 'utf8')
        .trim()
        .split('\n')
        .map((x) => x.trimEnd())
    : [];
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
    const r = setup();
    await r.start(spec, emit);
    const l = log();
    expect(l[0]).toBe('run --rm --pull=missing --entrypoint printenv agent-img PATH');
    expect(l[1]).toBe(
      'volume create --label ai-factory.run=abcd1234-run --label ai-factory.task=7 factory-7-abcd1234-tools',
    );
    const install = l[2] ?? '';
    expect(install).toContain('--name factory-7-abcd1234-tools');
    expect(install).toContain('--volume factory-toolcache:/opt/mise --volume factory-7-abcd1234-tools:/out');
    expect(install).toContain('--user root');
    expect(install).toMatch(/base-img -c .* sh java aqua:anthropics\/claude-code$/);
    const agent = l[3] ?? '';
    expect(agent).toContain('--volume factory-7-abcd1234-tools:/opt/mise');
    expect(agent).toContain('--env GRADLE_USER_HOME=/cache/gradle');
    expect(agent).toContain('--env JAVA_HOME=/opt/mise/installs/java/21');
    expect(agent).toContain(
      '--env PATH=/opt/mise/installs/java/21/bin:/opt/mise/installs/node/24/bin:/usr/local/bin:/usr/bin:/bin',
    );
    expect(agent).not.toContain('MISE_SHELL');
    expect(agent).toMatch(/ agent-img sleep infinity$/);
  });

  it('gives the project files, the strict mode, and no global config to the installer', async () => {
    const r = setup();
    await r.start(spec, emit);
    const install = log()[2] ?? '';
    expect(install).toContain('--env FACTORY_TOOLS=[tools]');
    expect(install).toContain('--env FACTORY_TOOLS_LOCK=lockfile_version = 5');
    expect(install).toContain('--env MISE_LOCKED=1');
    expect(install).toContain('--env MISE_TRUSTED_CONFIG_PATHS=/tmp/factory-tools');
    expect(install).not.toContain('MISE_GLOBAL_CONFIG_FILE');
  });

  it('writes the exact version and the checksum of each tool to the run log', async () => {
    const r = setup();
    const lines: string[] = [];
    await r.start(spec, ((_s: string, e: { text?: string }) => lines.push(e.text ?? '')) as never);
    expect(lines).toContain('Installed java 21.54.201.0 (sha256:aaa)');
    expect(lines).toContain('Installed aqua:anthropics/claude-code 2.1.323 (no checksum)');
    expect(lines.findIndex((l) => l.startsWith('Installed the tools in'))).toBeGreaterThan(
      lines.indexOf('Installed java 21.54.201.0 (sha256:aaa)'),
    );
  });

  it('refuses a spec with an empty lock', async () => {
    const r = setup();
    await expect(r.start({ ...spec, tools: { ...spec.tools!, lock: '' } }, emit)).rejects.toThrow(/no lock/);
  });

  it('names the tool and the page when a checksum does not match', async () => {
    const r = setup({
      'install.err': 'mise ERROR something\nmise ERROR Checksum mismatch for java: expected sha256:aaa\n',
    });
    await expect(r.start(spec, emit)).rejects.toThrow(
      'The tool java does not match its lock: mise ERROR Checksum mismatch for java: expected sha256:aaa. See https://factory.test/settings/tools.',
    );
  });

  it('lists all tools when the lock error names none, also for a missing lock entry', async () => {
    const r = setup({ 'install.err': 'mise ERROR no lockfile entry found\n' });
    await expect(r.start(spec, emit)).rejects.toThrow(
      /The tool java, aqua:anthropics\/claude-code does not match its lock: mise ERROR no lockfile entry found\. See https/,
    );
  });

  it('gives no tool volume and no installer to a run with no tools', async () => {
    const r = setup();
    await r.start({ ...spec, tools: undefined }, emit);
    expect(log()).toHaveLength(1);
    expect(log()[0]).not.toContain('/opt/mise');
  });

  it('fails the start with the last lines of the installer and removes the run', async () => {
    const r = setup({ 'install.err': 'mise ERROR no such tool: jaav\n' });
    await expect(r.start(spec, emit)).rejects.toThrow(
      /Cannot install the tools \(exit code 1\): mise ERROR no such tool/,
    );
    expect(log().some((x) => x.startsWith('volume ls --quiet --filter label=ai-factory.run=abcd1234-run'))).toBe(true);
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
