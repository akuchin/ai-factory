import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MockActivityEnvironment } from '@temporalio/testing';
import { defaultPipeline, type Pipeline, type PipelineStep, type RunState, ZERO_USAGE } from '@ai-factory/shared';
import { SimulatedAgent } from '../../src/agent/simulated';
import type { Agent, AgentContext, AgentInput, AgentResult, IssueSnapshot } from '../../src/agent/types';
import { loadConfig } from '../../src/config';
import { Redactor, runLogPath } from '../../src/events/log';
import { GitMirror } from '../../src/git/mirror';
import { RunnerPool } from '../../src/runner/pool';
import { SimulatedRunner } from '../../src/runner/simulated';
import type { Runner } from '../../src/runner/types';
import { createActivities, type StepInput, type StepResult } from '../../src/temporal/activities';

const REPO = 'test/demo';
const TOKEN_ENV = 'TEST_GITHUB_TOKEN';

export interface RecordedRun {
  id: string;
  step: string;
  state: string;
  summary?: string;
  error?: string;
  findings: unknown[];
  usage?: unknown;
}

export type Script = (input: AgentInput, ctx: AgentContext) => Promise<Partial<AgentResult>> | Partial<AgentResult>;

export class ScriptedAgent implements Agent {
  readonly id = 'scripted';
  readonly requiredRunnerType = null;
  readonly usesRepository = false;
  readonly usesWorkspaceInputs = false;
  readonly defaultImage = 'test/scripted';
  constructor(private readonly script: Script) {}
  modelFor(): string | null {
    return null;
  }
  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const r = await this.script(input, ctx);
    return {
      outcome: 'succeeded',
      summary: 'Scripted result.',
      checkpoint: null,
      outputs: {},
      findings: [],
      usage: ZERO_USAGE,
      ...r,
    };
  }
}

export class GitEditAgent implements Agent {
  readonly id = 'git-edit';
  readonly requiredRunnerType = 'docker' as const;
  readonly usesRepository = true;
  readonly usesWorkspaceInputs = true;
  readonly defaultImage = 'test/git-edit';
  constructor(private readonly files: Record<string, string>) {}
  modelFor(): string | null {
    return null;
  }
  async run(input: AgentInput): Promise<AgentResult> {
    const r = input.repository;
    if (!r) throw new Error('The factory gave no repository to an agent with usesRepository.');
    const dir = mkdtempSync(join(tmpdir(), 'test-agent-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: join(dir, 'repo'), stdio: ['ignore', 'pipe', 'pipe'] });
      writeFileSync(join(dir, 'in.bundle'), r.bundle);
      execFileSync('git', ['init', '-q', join(dir, 'repo')]);
      git(
        'fetch',
        '-q',
        join(dir, 'in.bundle'),
        `+refs/remotes/origin/${r.defaultBranch}:refs/remotes/origin/${r.defaultBranch}`,
      );
      git('checkout', '-q', '-B', r.branch, `refs/remotes/origin/${r.defaultBranch}`);
      for (const [path, content] of Object.entries(this.files)) {
        mkdirSync(dirname(join(dir, 'repo', path)), { recursive: true });
        writeFileSync(join(dir, 'repo', path), content);
      }
      git('add', '-A');
      git(
        '-c',
        'user.name=Test Agent',
        '-c',
        'user.email=agent@example.com',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Test change',
      );
      git('bundle', 'create', '-q', join(dir, 'out.bundle'), `refs/heads/${r.branch}`);
      return {
        outcome: 'succeeded',
        summary: `Changed ${Object.keys(this.files).join(', ')}.`,
        checkpoint: null,
        outputs: {},
        findings: [],
        usage: ZERO_USAGE,
        branchBundle: new Uint8Array(readFileSync(join(dir, 'out.bundle'))),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** The factory gives agents with a repository only to Docker runners. */
export function dockerLikeRunner(name = 'test-docker'): SimulatedRunner {
  return Object.defineProperty(new SimulatedRunner(name, 'local', 2), 'type', { value: 'docker' });
}

/** A method that the in-memory Store does not have stops the test with its name. */
function memoryStore(
  issue: IssueSnapshot,
  save: { delayMs?: number; fails?: boolean } = {},
  extra: { pipeline: Pipeline | null; approvedSpec: { version: number; path: string } | null } = {
    pipeline: null,
    approvedSpec: null,
  },
) {
  const task = {
    id: 1,
    repo: REPO,
    issueNumber: issue.number,
    title: issue.title,
    branch: null as string | null,
    headSha: null as string | null,
    state: 'queued',
    statusLabel: null,
  };
  const runs: RecordedRun[] = [];
  const specs: { version: number; content: string; mermaidErrors: unknown[] }[] = [];
  const comments: { body: string; blockId: string }[] = [];
  const problems: string[] = [];
  const checkpoints: Uint8Array[] = [];
  const branches: { branch: string; head: string }[] = [];
  const approved: { version: number; path: string; sha: string }[] = [];
  const prs: { number: number; url: string }[] = [];
  const statusLabels: string[] = [];
  const taskRepos: { repo: string; branch: string }[] = [];
  const impl: Record<string, (...a: any[]) => unknown> = {
    getTask: async () => ({ ...task }),
    getTaskExtra: async () => ({ specChanges: 0, ...extra }),
    latestSpec: async () => specs.at(-1) ?? null,
    setApprovedSpec: async (_id: number, version: number, path: string, sha: string) =>
      void approved.push({ version, path, sha }),
    listTaskRepos: async () => taskRepos,
    listRuns: async () => [],
    listProblems: async () => [],
    setTaskPr: async (_id: number, number: number, url: string) => void prs.push({ number, url }),
    setStatusLabel: async (_id: number, label: string) => void statusLabels.push(label),
    setTaskRepoPr: async () => undefined,
    markInterrupted: async () => [],
    previousOutcomes: async (_id: number, step: string) =>
      runs.filter((r) => r.step === step).map((r) => r.state as RunState),
    startRun: async (r: { id: string; step: string }) =>
      void runs.push({ id: r.id, step: r.step, state: 'running', findings: [] }),
    finishRun: async (id: string, f: Omit<RecordedRun, 'id' | 'step'>) => {
      const r = runs.find((x) => x.id === id);
      if (r && r.state === 'running') Object.assign(r, f);
    },
    setRunRunner: async () => undefined,
    latestCheckpoint: async () => null,
    listSpecVersions: async () => specs.map((s) => ({ baseSha: null, ...s })),
    openComments: async () => [],
    markCommentsSent: async () => undefined,
    latestProblem: async () => null,
    saveSpec: async (_id: number, _run: string, content: string, x: { mermaidErrors?: unknown[] } = {}) => {
      if (save.delayMs) await new Promise((res) => setTimeout(res, save.delayMs));
      if (save.fails) throw new Error('The save failed.');
      specs.push({ version: specs.length + 1, content, mermaidErrors: x.mermaidErrors ?? [] });
      return specs.length;
    },
    applyReplies: async () => undefined,
    addComment: async (c: { body: string; blockId: string }) => void comments.push(c),
    addProblem: async (_id: number, _run: string, content: string) => void problems.push(content),
    saveCheckpoint: async (_id: number, _run: string, content: Uint8Array) => checkpoints.push(content),
    setTaskBranch: async (_id: number, branch: string, head: string) => {
      task.branch = branch;
      task.headSha = head;
      branches.push({ branch, head });
    },
    notify: async () => undefined,
    setRunnerBusy: async () => undefined,
  };
  const store = new Proxy(impl, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      const fn = target[prop];
      if (!fn)
        throw new Error(`The test Store has no fake for Store.${prop}. Add it to test/helpers/activities-env.ts.`);
      return fn;
    },
  });
  return { store, runs, specs, comments, problems, checkpoints, branches, approved, prs, statusLabels, extra };
}

export interface ActivityEnvOptions {
  /** Put the "sim:" markers here. */
  issueBody?: string;
  /** "simulated" is always there. */
  agents?: Record<string, Agent>;
  docker?: boolean;
  runner?: Runner;
  /** A spec save (`Store.saveSpec`) that waits this time. It makes `persistResult` slow. */
  saveDelayMs?: number;
  saveFails?: boolean;
  /** Replaces fields of the fake GitHub client. */
  github?: Record<string, unknown>;
  pipeline?: Pipeline;
}

export interface GitHubCalls {
  setStatusLabel: unknown[][];
  comment: unknown[][];
  upsertPullRequest: { head: string; base: string; title: string; body: string; draft: boolean }[];
}

/** `created` is the value that `upsertPullRequest` gives back. */
export function recordingGitHub(o: { created?: boolean } = {}) {
  const calls: GitHubCalls = { setStatusLabel: [], comment: [], upsertPullRequest: [] };
  const github = {
    write: true,
    setStatusLabel: async (...a: unknown[]) => void calls.setStatusLabel.push(a),
    comment: async (...a: unknown[]) => void calls.comment.push(a),
    upsertPullRequest: async (_r: unknown, pr: GitHubCalls['upsertPullRequest'][number]) => {
      calls.upsertPullRequest.push(pr);
      return { number: 7, url: `https://github.com/${REPO}/pull/7`, created: o.created ?? true };
    },
  };
  return { github, calls };
}

/** Only GitHub and PostgreSQL are fakes. */
export async function activityEnv(opts: ActivityEnvOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-activities-'));
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  writeFileSync(join(work, 'README.md'), '# Demo\n');
  git(work, 'add', '-A');
  git(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'Initial commit');
  git(work, 'push', '-q', origin, 'main');

  writeFileSync(
    join(dir, 'factory.yaml'),
    [
      'publicUrl: http://factory.test',
      'gitAuthor: { name: Test Factory, email: factory@example.com }',
      'agent: simulated',
      'repositories:',
      `  - repo: ${REPO}`,
      `    tokenEnv: ${TOKEN_ENV}`,
      'runners:',
      '  - { name: test-sim, type: simulated, slots: 2 }',
      '',
    ].join('\n'),
  );
  const processEnv = {
    ...process.env,
    FACTORY_CONFIG: join(dir, 'factory.yaml'),
    FACTORY_DATABASE_URL: 'postgres://not-used',
    FACTORY_DATA_DIR: join(dir, 'data'),
    [TOKEN_ENV]: 'not-used-by-a-local-origin',
  };
  const config = loadConfig(processEnv);

  const issue: IssueSnapshot = {
    repo: REPO,
    number: 1,
    title: 'Test task',
    body: opts.issueBody ?? 'Do the work.',
    url: `https://github.com/${REPO}/issues/1`,
    comments: [],
    readAt: new Date().toISOString(),
  };
  const github = {
    write: false,
    issueSnapshot: async () => ({ ...issue }),
    defaultBranchReader: async () => ({ sha: git(work, 'rev-parse', 'HEAD').trim(), read: async () => null }),
    ...opts.github,
  };
  const mem = memoryStore(
    issue,
    { delayMs: opts.saveDelayMs, fails: opts.saveFails },
    { pipeline: opts.pipeline ?? null, approvedSpec: null },
  );
  const runner = opts.runner ?? (opts.docker ? dockerLikeRunner() : new SimulatedRunner('test-sim', 'local', 2));
  const agents: Record<string, Agent> = { simulated: new SimulatedAgent(0), ...opts.agents };
  const mirror = new GitMirror(config.dataDir, processEnv, () => origin);
  const activities = createActivities({
    config,
    store: mem.store as never,
    github: github as never,
    mirror,
    pool: new RunnerPool([runner], mem.store as never),
    agents,
    redactor: new Redactor([]),
  });
  const env = new MockActivityEnvironment();

  /** `step` changes the fields of the code step. */
  const stepInput = (
    role: 'spec' | 'code',
    step: Partial<PipelineStep> = {},
    rest: Partial<StepInput> = {},
  ): StepInput => {
    const pipeline: Pipeline = defaultPipeline('simulated');
    const base = role === 'spec' ? pipeline.spec : pipeline.code;
    return { taskId: 1, step: { ...base, ...step }, round: 0, findings: [], ...rest };
  };
  const heartbeats: number[] = [];
  env.on('heartbeat', () => heartbeats.push(Date.now()));
  const run = (input: StepInput): Promise<StepResult> => env.run(activities.runAgentStep, input);
  const events = (runId: string): { type: string; [k: string]: unknown }[] =>
    readFileSync(runLogPath(config.dataDir, 1, runId), 'utf8')
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l));

  return {
    ...mem,
    env,
    activities,
    origin,
    mirrorPath: mirror.path(REPO),
    heartbeats,
    run,
    stepInput,
    events,
    issue,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
