/**
 * An integration test with the real Docker runner and a fake "claude" command.
 * It checks the full file and Git flow of a run with no model and no network.
 * It is skipped if Docker or the image factory/agent-base:1 is not available ("pnpm images" builds it).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultPipeline, type EventBody } from '@ai-factory/shared';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { PromptService } from '../src/prompts/service';
import { CLAUDE_MODELS } from '../src/config';
import type { AgentInput, RepositoryInput } from '../src/agent/types';
import type { StepSecrets } from '../src/secrets';
import { GitMirror } from '../src/git/mirror';
import { DockerRunner } from '../src/runner/docker';

const IMAGE = 'factory/agent-test:1';

function dockerReady(): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', 'factory/agent-base:1'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const FAKE_CLAUDE = `#!/bin/sh
prompt=$(cat)
[ -n "$TEST_CLAUDE_TOKEN" ] || { echo "no credentials" >&2; exit 3; }
if env | grep -q GITHUB; then echo "a GitHub variable is in the container" >&2; exit 4; fi
echo "$@" > /work/out/args.txt
echo '{"type":"system","subtype":"init","model":"fake-model"}'
if [ -f /home/agent/.edgerc ]; then
  { stat -c '%a %U' /home/agent/.edgerc; cat /home/agent/.edgerc; } > /work/out/secret-file.txt
fi
[ -z "$TEST_API_TOKEN" ] || echo "$TEST_API_TOKEN" > /work/out/secret-env.txt
case "$prompt" in
  *"Your role: developer"*)
    if [ -d tools/.git ]; then
      echo "tool" > tools/tool.txt
      git -C tools add tool.txt && git -C tools commit -q -m "Add tool.txt" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
      echo "left" > tools/left.txt
    fi
    echo "hello" > hello.txt
    git add hello.txt && git commit -q -m "Add hello.txt" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
    echo "left" > left.txt
    printf -- '- code: added hello.txt\\n' > /work/out/notes.md
    echo '{"outcome":"succeeded","summary":"Added hello.txt."}' > /work/out/result.json ;;
  *"Your role: code reviewer"*)
    git diff --stat origin/main...HEAD >&2
    echo '[{"severity":"blocking","title":"No test","file":"hello.txt","line":1},{"severity":"strange","title":"Odd"}]' > /work/out/findings.json ;;
esac
echo '{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"git commit"}}],"usage":{"input_tokens":5,"output_tokens":2}}}'
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Finished.","total_cost_usd":0.01,"num_turns":1}'
`;

const prompts = await PromptService.create();

describe.skipIf(!dockerReady())('ClaudeCodeAgent in a Docker container', () => {
  let dir: string;
  let origin: string;
  const env = { ...process.env, TEST_GITHUB_TOKEN: 'not-used-by-a-local-origin', TEST_CLAUDE_TOKEN: 'fake-token' };
  const runner = new DockerRunner('test', 'local', 1, env);
  let mirror: GitMirror;
  const repoSettings = { repo: 'owner/demo', tokenEnv: 'TEST_GITHUB_TOKEN' };
  const toolsSettings = { repo: 'owner/tools', tokenEnv: 'TEST_GITHUB_TOKEN' };
  let toolsOrigin: string;
  const agent = new ClaudeCodeAgent(
    { models: CLAUDE_MODELS, credentialEnv: ['TEST_CLAUDE_TOKEN'], image: IMAGE },
    prompts,
    env,
  );

  beforeAll(() => {
    const b64 = Buffer.from(FAKE_CLAUDE).toString('base64');
    execFileSync('docker', ['build', '-q', '-t', IMAGE, '-'], {
      input: `FROM factory/agent-base:1\nUSER root\nRUN echo ${b64} | base64 -d > /usr/local/bin/claude && chmod 755 /usr/local/bin/claude\nUSER agent\n`,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    dir = mkdtempSync(join(tmpdir(), 'factory-test-'));
    origin = join(dir, 'origin');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: origin, stdio: 'ignore' });
    execFileSync('git', ['init', '-q', '-b', 'main', origin]);
    writeFileSync(join(origin, 'README.md'), '# Demo\n');
    git('add', '.');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Initial commit');
    toolsOrigin = join(dir, 'tools-origin');
    execFileSync('git', ['init', '-q', '-b', 'trunk', toolsOrigin]);
    writeFileSync(join(toolsOrigin, 'README.md'), '# Tools\n');
    execFileSync('git', ['add', '.'], { cwd: toolsOrigin });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Tools'], {
      cwd: toolsOrigin,
    });
    mirror = new GitMirror(join(dir, 'data'), env, (repo) => (repo === 'owner/tools' ? toolsOrigin : origin));
  }, 120_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function runStep(
    role: 'code' | 'review',
    opts: { branch?: string; withTools?: boolean; prepare?: string; secrets?: StepSecrets } = {},
  ) {
    const p = defaultPipeline('claude-code');
    const step = role === 'code' ? p.code : p.checks[0]!;
    const { defaultBranch, baseSha } = await mirror.fetch(repoSettings);
    const branch = opts.branch ?? 'factory/14';
    const withCheckouts = [];
    if (opts.withTools) {
      const f = await mirror.fetch(toolsSettings);
      const tip = await mirror.tip(toolsSettings.repo, branch);
      const refs = [`refs/remotes/origin/${f.defaultBranch}`, ...(tip ? [`refs/heads/${branch}`] : [])];
      withCheckouts.push({
        repo: toolsSettings.repo,
        path: 'tools',
        bundle: await mirror.bundle(toolsSettings.repo, refs),
        ...f,
        branchTip: tip,
      });
    }
    const branchTip = await mirror.tip(repoSettings.repo, branch);
    const refs = [`refs/remotes/origin/${defaultBranch}`, ...(branchTip ? [`refs/heads/${branch}`] : [])];
    const repository: RepositoryInput = {
      bundle: await mirror.bundle(repoSettings.repo, refs),
      defaultBranch,
      baseSha,
      branch,
      branchTip,
      gitAuthor: { name: 'Factory Test', email: 'factory@example.com' },
      with: withCheckouts,
    };
    const input: AgentInput = {
      taskId: 1,
      runId: `00000000-0000-0000-0000-00000000000${role === 'code' ? 1 : 2}`,
      step,
      round: 0,
      attempt: 1,
      previousOutcomes: [],
      issue: {
        repo: 'owner/demo',
        number: 14,
        title: 'Add hello',
        body: 'Add hello.txt',
        url: 'https://example.com/14',
        comments: [],
        readAt: '',
      },
      checkpoint: null,
      comments: [],
      problem: null,
      specBase: null,
      instruction: null,
      check: null,
      prepare: opts.prepare ? { script: opts.prepare, source: '.ai-factory/prepare.sh', maxSeconds: 60 } : null,
      findings: [],
      spec: '# Spec\n\nR1: hello.txt exists.\n',
      secrets: opts.secrets,
      repository,
    };
    const events: EventBody[] = [];
    const ws = await runner.start({ taskId: 1, runId: input.runId, image: IMAGE, env: {} }, (_s, e) => events.push(e));
    try {
      const result = await agent.run(input, {
        runner,
        workspace: ws,
        emit: (_s, e) => events.push(e),
        signal: new AbortController().signal,
      });
      // After the run, the secret files and their copies in /work/in must not exist.
      const left = await runner.exec(ws, ['sh', '-c', 'test ! -e /home/agent/.edgerc && test ! -e /work/in/secrets'], {
        signal: new AbortController().signal,
      });
      return { result, events, branch, secretsLeft: left.exitCode !== 0 };
    } finally {
      await runner.remove(ws);
    }
  }

  it('runs the code step and returns the commits as a bundle', async () => {
    const { result, events, branch } = await runStep('code');
    expect(result.error).toBeUndefined();
    expect(result.outcome).toBe('succeeded');
    expect(result.summary).toBe('Added hello.txt.');
    expect(new TextDecoder().decode(result.checkpoint!)).toContain('added hello.txt');
    expect(result.usage.costUsd).toBe(0.01);
    expect(result.model).toBe('fake-model');
    expect(new TextDecoder().decode(result.outputs['out/args.txt']!)).toContain('--model sonnet');
    expect(events.some((e) => e.type === 'tool.call' && e.name === 'Bash')).toBe(true);

    const head = await mirror.importBranch(repoSettings.repo, result.branchBundle!, branch);
    const commits = await mirror.log(repoSettings.repo, 'refs/remotes/origin/main', branch);
    expect(commits.map((c) => c.subject)).toEqual(['Add hello.txt', 'Add the changes that the agent did not commit']);
    expect(commits.at(-1)!.sha).toBe(head);
    const messages = execFileSync('git', ['log', '--format=%B', `refs/remotes/origin/main..${head}`], {
      cwd: mirror.path(repoSettings.repo),
    }).toString();
    expect(messages).not.toMatch(/co-authored-by/i);
    const author = execFileSync('git', ['log', '-1', '--format=%an <%ae>', head], {
      cwd: mirror.path(repoSettings.repo),
    })
      .toString()
      .trim();
    expect(author).toBe('Factory Test <factory@example.com>');
  }, 120_000);

  it('runs the review step on the task branch and reads the findings', async () => {
    const { result, events } = await runStep('review');
    expect(result.outcome).toBe('succeeded');
    expect(result.findings).toEqual([
      { source: 'review', severity: 'blocking', title: 'No test', file: 'hello.txt', line: 1 },
      { source: 'review', severity: 'info', title: 'Odd' },
    ]);
    expect(result.checkpoint).toBeNull();
    // The diff on stderr shows that the container has the task branch with the commits of the code step.
    expect(events.some((e) => e.type === 'log' && e.text.includes('hello.txt'))).toBe(true);
  }, 120_000);

  it('gives the "with" repositories as checkouts and returns their commits', async () => {
    const branch = 'factory/15';
    const { result, events } = await runStep('code', { branch, withTools: true });
    expect(result.error).toBeUndefined();
    expect(result.outcome).toBe('succeeded');
    expect(events.some((e) => e.type === 'log' && e.text.includes('Repository ready in /work/repo/tools'))).toBe(true);

    // The main repository does not take the files of the checkout.
    const head = await mirror.importBranch(repoSettings.repo, result.branchBundle!, branch);
    const mainFiles = execFileSync('git', ['diff', '--name-only', `refs/remotes/origin/main...${head}`], {
      cwd: mirror.path(repoSettings.repo),
    })
      .toString()
      .split('\n')
      .filter(Boolean);
    expect(mainFiles.sort()).toEqual(['hello.txt', 'left.txt']);

    // The checkout has its own commits on the same branch, with no co-author line.
    const toolsBundle = result.withBundles?.['owner/tools'];
    expect(toolsBundle).toBeDefined();
    const toolsHead = await mirror.importBranch(toolsSettings.repo, toolsBundle!, branch);
    const commits = await mirror.log(toolsSettings.repo, 'refs/remotes/origin/trunk', branch);
    expect(commits.map((c) => c.subject)).toEqual(['Add tool.txt', 'Add the changes that the agent did not commit']);
    expect(commits.at(-1)!.sha).toBe(toolsHead);
    const messages = execFileSync('git', ['log', '--format=%B', `refs/remotes/origin/trunk..${toolsHead}`], {
      cwd: mirror.path(toolsSettings.repo),
    }).toString();
    expect(messages).not.toMatch(/co-authored-by/i);
  }, 120_000);

  it('runs the prepare script before the agent and keeps its files out of the commits', async () => {
    const branch = 'factory/16';
    const prepare = [
      'mkdir -p deps tools/deps && echo x > deps/a.txt && echo y > tools/deps/b.txt',
      'echo "$FACTORY_STEP $FACTORY_BRANCH" > /work/out/prepared.txt',
      'echo "prepared"',
    ].join('\n');
    const { result, events } = await runStep('code', { branch, withTools: true, prepare });
    expect(result.error).toBeUndefined();
    expect(result.outcome).toBe('succeeded');
    expect(new TextDecoder().decode(result.outputs['out/prepared.txt']!)).toBe(`code ${branch}\n`);
    expect(events.some((e) => e.type === 'log' && e.text === '[prepare] prepared')).toBe(true);

    const head = await mirror.importBranch(repoSettings.repo, result.branchBundle!, branch);
    const mainFiles = execFileSync('git', ['diff', '--name-only', `refs/remotes/origin/main...${head}`], {
      cwd: mirror.path(repoSettings.repo),
    }).toString();
    expect(mainFiles).not.toContain('deps/');
    const toolsHead = await mirror.importBranch(toolsSettings.repo, result.withBundles!['owner/tools']!, branch);
    const toolsFiles = execFileSync('git', ['diff', '--name-only', `refs/remotes/origin/trunk...${toolsHead}`], {
      cwd: mirror.path(toolsSettings.repo),
    }).toString();
    expect(toolsFiles).not.toContain('deps/');
  }, 120_000);

  it('stops the run when the prepare script changes a file that Git tracks', async () => {
    const { result } = await runStep('code', { branch: 'factory/17', prepare: 'echo changed >> README.md' });
    expect(result.outcome).toBe('failed');
    expect(result.error).toMatch(/prepare script .* failed with exit code 3/);
    expect(result.error).toContain('README.md');
  }, 120_000);

  it('stops the run when the prepare script fails', async () => {
    const { result } = await runStep('code', { branch: 'factory/18', prepare: 'echo "no network" >&2\nexit 7' });
    expect(result.outcome).toBe('failed');
    expect(result.error).toBe('The prepare script .ai-factory/prepare.sh failed with exit code 7: no network');
  }, 120_000);

  it('gives the project secrets to the prepare script and the agent, and removes the files after the agent', async () => {
    const edgerc = '[default]\nclient_secret = abcdefgh12345678\nhost = akab-test.luna.akamaiapis.net\n';
    const secrets: StepSecrets = {
      files: [{ secret: 'akamai-edgerc', path: '/home/agent/.edgerc', content: new TextEncoder().encode(edgerc) }],
      env: { TEST_API_TOKEN: 'api-token-value' },
    };
    const prepare =
      'stat -c "%a" /home/agent/.edgerc > /work/out/prepared-file.txt\necho "$TEST_API_TOKEN" > /work/out/prepared-env.txt';
    const { result, secretsLeft } = await runStep('code', { branch: 'factory/19', prepare, secrets });
    expect(result.error).toBeUndefined();
    const text = (name: string) => new TextDecoder().decode(result.outputs[`out/${name}`]!);
    expect(text('secret-file.txt')).toBe(`600 agent\n${edgerc}`);
    expect(text('secret-env.txt')).toBe('api-token-value\n');
    expect(text('prepared-file.txt')).toBe('600\n');
    expect(text('prepared-env.txt')).toBe('api-token-value\n');
    expect(secretsLeft).toBe(false);
  }, 120_000);

  it('removes the containers of the runs', async () => {
    expect(await runner.listOrphans(new Set())).toEqual([]);
  });
});
