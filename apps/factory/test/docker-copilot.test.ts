/**
 * An integration test of CopilotCliAgent with the real Docker runner and a fake "copilot" command.
 * It checks the command line, the token variable, the usage file, and the commits, with no model and no network.
 * It is skipped if Docker or the image factory/agent-base:1 is not available ("pnpm images" builds it).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultPipeline, type EventBody } from '@ai-factory/shared';
import { CopilotCliAgent } from '../src/agent/copilot-cli';
import type { AgentInput } from '../src/agent/types';
import { COPILOT_MODELS } from '../src/config';
import { GitMirror } from '../src/git/mirror';
import { PromptService } from '../src/prompts/service';
import { DockerRunner } from '../src/runner/docker';

const IMAGE = 'factory/agent-test-copilot:1';

function dockerReady(): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', 'factory/agent-base:1'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const FAKE_COPILOT = `#!/bin/sh
prompt=$(cat)
[ "$COPILOT_GITHUB_TOKEN" = "fake-copilot-token" ] || { echo "no token in COPILOT_GITHUB_TOKEN" >&2; exit 3; }
[ -z "$TEST_COPILOT_SOURCE" ] || { echo "the source variable is in the container" >&2; exit 4; }
echo "$@" > /work/out/args.txt
usage=""
while [ $# -gt 0 ]; do
  [ "$1" = "--usage-output-file" ] && usage="$2"
  shift
done
echo '{"type":"session.start","data":{"selectedModel":"claude-sonnet-5.5","copilotVersion":"0.0.0"}}'
case "$prompt" in
  *"Your role: developer"*)
    echo "hello" > hello.txt
    git add hello.txt && git commit -q -m "Add hello.txt" -m "Co-authored-by: Copilot <copilot@github.com>"
    echo '{"outcome":"succeeded","summary":"Added hello.txt."}' > /work/out/result.json ;;
esac
echo '{"type":"assistant.message","data":{"model":"claude-sonnet-5.5","content":"","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":{"command":"git commit"}}]}}'
echo '{"type":"tool.execution_complete","data":{"toolCallId":"t1","success":true,"result":{"content":"ok"}}}'
echo '{"type":"assistant.message","data":{"model":"claude-sonnet-5.5","content":"Finished.","toolRequests":[]}}'
echo '{"type":"session.usage_checkpoint","data":{"totalNanoAiu":2000000000}}'
echo '{"totalNanoAiu":3000000000,"modelMetrics":{"claude-sonnet-5.5":{"usage":{"inputTokens":120,"outputTokens":7,"cacheReadTokens":100}}}}' > "$usage"
echo '{"type":"result","exitCode":0}'
`;

const prompts = await PromptService.create();

describe.skipIf(!dockerReady())('CopilotCliAgent in a Docker container', () => {
  let dir: string;
  let origin: string;
  let mirror: GitMirror;
  const env = {
    ...process.env,
    TEST_GITHUB_TOKEN: 'not-used-by-a-local-origin',
    TEST_COPILOT_SOURCE: 'fake-copilot-token',
  };
  const runner = new DockerRunner('test', 'local', 1, env);
  const repoSettings = { repo: 'owner/demo', tokenEnv: 'TEST_GITHUB_TOKEN' };
  const agent = new CopilotCliAgent(
    { models: COPILOT_MODELS, credentialEnv: ['TEST_COPILOT_SOURCE'], image: IMAGE },
    prompts,
    env,
  );

  beforeAll(() => {
    const b64 = Buffer.from(FAKE_COPILOT).toString('base64');
    execFileSync('docker', ['build', '-q', '-t', IMAGE, '-'], {
      input: `FROM factory/agent-base:1\nUSER root\nRUN echo ${b64} | base64 -d > /usr/local/bin/copilot && chmod 755 /usr/local/bin/copilot\nUSER agent\n`,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    dir = mkdtempSync(join(tmpdir(), 'factory-copilot-test-'));
    origin = join(dir, 'origin');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: origin, stdio: 'ignore' });
    execFileSync('git', ['init', '-q', '-b', 'main', origin]);
    writeFileSync(join(origin, 'README.md'), '# Demo\n');
    git('add', '.');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Initial commit');
    mirror = new GitMirror(join(dir, 'data'), env, () => origin);
  }, 120_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('runs the code step and returns the commits, the cost, and the tokens', async () => {
    const step = { ...defaultPipeline('copilot-cli').code, maxCostUsd: 2 };
    const { defaultBranch, baseSha } = await mirror.fetch(repoSettings);
    const branch = 'factory/21';
    const input: AgentInput = {
      taskId: 1,
      runId: '00000000-0000-0000-0000-000000000021',
      step,
      round: 0,
      attempt: 1,
      previousOutcomes: [],
      issue: {
        repo: 'owner/demo',
        number: 21,
        title: 'Add hello',
        body: 'Add hello.txt',
        url: 'https://example.com/21',
        comments: [],
        readAt: '',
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
      repository: {
        bundle: await mirror.bundle(repoSettings.repo, [`refs/remotes/origin/${defaultBranch}`]),
        defaultBranch,
        baseSha,
        branch,
        branchTip: null,
        gitAuthor: { name: 'Factory Test', email: 'factory@example.com' },
        with: [],
      },
    };
    const events: EventBody[] = [];
    const ws = await runner.start({ taskId: 1, runId: input.runId, image: IMAGE, env: {} }, (_s, e) => events.push(e));
    let result: Awaited<ReturnType<typeof agent.run>>;
    try {
      result = await agent.run(input, {
        runner,
        workspace: ws,
        emit: (_s, e) => events.push(e),
        signal: new AbortController().signal,
      });
    } finally {
      await runner.remove(ws);
    }

    expect(result.error).toBeUndefined();
    expect(result.outcome).toBe('succeeded');
    expect(result.summary).toBe('Added hello.txt.');
    expect(result.model).toBe('claude-sonnet-5.5');
    // The usage file replaces the live cost of the output.
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 7, cacheReadTokens: 100, costUsd: 0.03 });
    const args = new TextDecoder().decode(result.outputs['out/args.txt']!);
    expect(args).toContain('--model claude-sonnet-5.5');
    expect(args).toContain('--max-ai-credits 200');
    expect(args).toContain('--secret-env-vars COPILOT_GITHUB_TOKEN');
    expect(args).toContain('--disable-builtin-mcps');
    expect(events.some((e) => e.type === 'tool.call' && e.name === 'bash')).toBe(true);
    expect(events).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0.02 },
    });

    const head = await mirror.importBranch(repoSettings.repo, result.branchBundle!, branch);
    const messages = execFileSync('git', ['log', '--format=%B', `refs/remotes/origin/main..${head}`], {
      cwd: mirror.path(repoSettings.repo),
    }).toString();
    expect(messages).toContain('Add hello.txt');
    expect(messages).not.toMatch(/co-authored-by/i);
  }, 120_000);
});
