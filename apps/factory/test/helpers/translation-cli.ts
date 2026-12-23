import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../../src/config';

type Settings = Config['claude'][string];
type CliConfig = Pick<Config, 'agent' | 'translation'> & {
  claude: Config['claude'] & { 'claude-code': Settings };
  copilot: Config['copilot'] & { 'copilot-cli': Settings };
  opencode: Config['opencode'] & { opencode: Settings };
};

export function cliConfig(agent: Config['agent']): CliConfig {
  return {
    agent,
    claude: {
      'claude-code': {
        models: { light: 'haiku' },
        credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
        image: 'base-img:1',
        tools: { cli: '1.2.3' },
      },
      'team-claude': {
        models: { light: 'team-haiku' },
        credentialEnv: [{ env: 'TEAM_CLAUDE_TOKEN', as: 'CLAUDE_CODE_OAUTH_TOKEN' }],
        image: 'team-base:1',
        tools: {},
      },
    },
    copilot: {
      'copilot-cli': {
        models: { light: 'gpt-light' },
        credentialEnv: ['COPILOT_TOKEN_A', 'COPILOT_TOKEN_B'],
        image: 'base-img:1',
        tools: { cli: '1.2.3' },
      },
    },
    opencode: {
      opencode: {
        models: { light: 'p/light' },
        credentialEnv: ['OC_KEY_A', 'OC_KEY_B', 'OC_KEY_C'],
        image: 'base-img:1',
        tools: { cli: '1.2.3' },
      },
    },
    translation: { level: 'light', glossary: ['pull request', 'runner'], maxCostUsd: 0.5, maxSeconds: 5 },
  } as unknown as CliConfig;
}

export interface FakeDocker {
  dir: string;
  calls(): string[][];
  stdin(): string;
  env(): string;
}

export function fakeDocker(opts: { stdout?: string; exit?: number; stderr?: string; hang?: boolean }): FakeDocker {
  const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'stdout.txt'), opts.stdout ?? '');
  const script = `#!/bin/sh
echo "$@" | tr ' ' '\\n' > "${dir}/args-$1.txt"
echo "$1" >> "${dir}/calls.txt"
if [ "$1" = "rm" ]; then echo "$@" >> "${dir}/rm.txt"; exit 0; fi
env > "${dir}/env.txt"
cat > "${dir}/stdin.txt"
${opts.hang ? `touch "${dir}/ready"\nexec sleep 60` : ''}
cat "${dir}/stdout.txt"
${opts.stderr ? `echo "${opts.stderr}" >&2` : ''}
exit ${opts.exit ?? 0}
`;
  writeFileSync(join(dir, 'docker'), script);
  chmodSync(join(dir, 'docker'), 0o755);
  process.env.PATH = `${dir}:${process.env.PATH}`;
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  return {
    dir,
    calls: () => [read('args-run.txt').split('\n').filter(Boolean)],
    stdin: () => read('stdin.txt'),
    env: () => read('env.txt'),
  };
}
