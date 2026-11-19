import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { AgentInput } from '../../src/agent/types';
import type { IssueSnapshot } from '../../src/domain/issue';
import { AGENT_BASE_IMAGE as BASE_IMAGE, defaultPipeline } from './defaults';

export function dockerReady(): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', BASE_IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The script goes in as base64, so no quote or newline in it can break the Dockerfile line. */
export function buildFakeCliImage(name: string, script: string): string {
  const tag = `factory/agent-test-${name}:1`;
  const b64 = Buffer.from(script).toString('base64');
  execFileSync('docker', ['build', '-q', '-t', tag, '-'], {
    input: `FROM ${BASE_IMAGE}\nUSER root\nRUN echo ${b64} | base64 -d > /usr/local/bin/${name} && chmod 755 /usr/local/bin/${name}\nUSER agent\n`,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  return tag;
}

/** `dir` is the folder of the new repository. */
export function makeOrigin(dir: string, files: Record<string, string>, branch = 'main'): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['init', '-q', '-b', branch, dir]);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git('add', '.');
  git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Initial commit');
  return dir;
}

export function agentInput(
  overrides: Partial<Omit<AgentInput, 'issue'>> & { issue?: Partial<IssueSnapshot> } = {},
): AgentInput {
  const { issue, ...rest } = overrides;
  return {
    taskId: 1,
    runId: '00000000-0000-0000-0000-000000000001',
    step: defaultPipeline('claude-code').code,
    round: 0,
    attempt: 1,
    previousOutcomes: [],
    issue: {
      repo: 'owner/demo',
      number: 1,
      title: 'Add hello',
      body: 'Add hello.txt',
      url: 'https://example.com/1',
      comments: [],
      readAt: '',
      ...issue,
    },
    checkpoint: null,
    comments: [],
    problem: null,
    specBase: null,
    instruction: null,
    check: null,
    prepare: null,
    findings: [],
    spec: '# Spec\n\nR1: hello.txt exists.\n',
    ...rest,
  };
}
