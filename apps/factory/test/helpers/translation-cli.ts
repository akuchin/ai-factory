import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../../src/config';

export function cliConfig(
  agent: Config['agent'],
): Pick<Config, 'agent' | 'claude' | 'copilot' | 'opencode' | 'translation'> {
  return {
    agent,
    claude: {
      models: { light: 'haiku', standard: 'sonnet', heavy: 'opus' },
      credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
      image: 'agent-base:1',
    },
    copilot: {
      models: { light: 'gpt-light', standard: 'gpt-std', heavy: 'gpt-heavy' },
      credentialEnv: ['COPILOT_TOKEN_A', 'COPILOT_TOKEN_B'],
      image: 'agent-base:1',
    },
    opencode: {
      models: { light: 'p/light', standard: 'p/std', heavy: 'p/heavy' },
      credentialEnv: ['OC_KEY_A', 'OC_KEY_B', 'OC_KEY_C'],
      image: 'agent-base:1',
    },
    translation: { level: 'light', glossary: ['pull request', 'runner'], maxCostUsd: 0.5, maxSeconds: 5 },
  } as unknown as Pick<Config, 'agent' | 'claude' | 'copilot' | 'opencode' | 'translation'>;
}

export interface FakeDocker {
  dir: string;
  calls(): string[][];
  stdin(): string;
  env(): string;
}

export function fakeDocker(opts: { stdout?: string; exit?: number; stderr?: string; sleep?: number }): FakeDocker {
  const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  writeFileSync(join(dir, 'stdout.txt'), opts.stdout ?? '');
  const script = `#!/bin/sh
echo "$@" | tr ' ' '\\n' > "${dir}/args-$1.txt"
echo "$1" >> "${dir}/calls.txt"
if [ "$1" = "rm" ]; then echo "$@" >> "${dir}/rm.txt"; exit 0; fi
env > "${dir}/env.txt"
cat > "${dir}/stdin.txt"
${opts.sleep ? `sleep ${opts.sleep}` : ''}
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
