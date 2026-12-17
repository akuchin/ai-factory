import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MockActivityEnvironment } from '@temporalio/testing';
import {
  type ApprovalUser,
  type MermaidError,
  type Pipeline,
  type ResolvedStep,
  type PrReviewDto,
  type PrRoundDto,
  type PrRoute,
  type RunDto,
  type RunState,
  type TaskRepoDto,
  ZERO_USAGE,
  type SpecApprovalKind,
  type SpecQuestion,
} from '@ai-factory/shared';
import { SimulatedAgent } from '../../src/agent/simulated';
import type { IssueSnapshot } from '../../src/domain/issue';
import type { PrRoundSync, PrTarget, TriageResult } from '../../src/domain/pr';
import type { Agent, AgentContext, AgentInput, AgentResult } from '../../src/agent/types';
import { loadConfig, type BaseBranchConfig } from '../../src/config';
import { Redactor, runLogPath } from '../../src/events/log';
import { GitHubPullRequestSource, selectPullRequestSource } from '../../src/github/pr-source';
import { SimulatedPullRequestSource } from '../../src/github/simulated-pr';
import { LocalGitMirror } from '../../src/git/mirror';
import { RunnerPool } from '../../src/runner/pool';
import { SimulatedRunner } from '../../src/runner/simulated';
import type { Runner } from '../../src/runner/types';
import { createActivities, type StepInput } from '../../src/temporal/activities';
import type { AnyStepResult } from './step-types';
import {
  asGitHub,
  asStore,
  commentRow,
  fakeGitHub,
  fakeStore,
  type GitHubClient,
  specVersionRow,
  splitGitHub,
  taskRow,
} from './typed-fakes';
import { defaultPipeline } from './defaults';

const REPO = 'test/demo';
const TOKEN_ENV = 'TEST_GITHUB_TOKEN';

type TestPrReview = PrReviewDto &
  Partial<PrTarget> & { comments: (PrReviewDto['comments'][number] & Partial<PrTarget>)[] };

const targetOf = (x: Partial<PrTarget>): PrTarget => ({ prRepo: x.prRepo ?? null, prNumber: x.prNumber ?? null });

export interface RecordedRun {
  id: string;
  step: string;
  state: string;
  summary?: string;
  error?: string;
  findings: unknown[];
  usage?: unknown;
  runner?: string;
  attempt?: number;
  startedAt?: string;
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

export function dockerLikeRunner(name = 'test-docker'): SimulatedRunner {
  return Object.defineProperty(new SimulatedRunner(name, 'local', 2), 'type', { value: 'docker' });
}

function runDto(r: RecordedRun): RunDto {
  return {
    id: r.id,
    taskId: 1,
    step: r.step,
    state: r.state as RunState,
    runner: r.runner ?? null,
    attempt: r.attempt ?? 1,
    startedAt: r.startedAt ?? new Date().toISOString(),
  } as RunDto;
}

function memoryStore(
  issue: IssueSnapshot,
  save: { delayMs?: number; fails?: boolean } = {},
  extra: {
    pipeline: Pipeline | null;
    withRepos?: string[] | null;
    approvedSpec: {
      version: number;
      path: string;
      sha: string;
      by: SpecApprovalKind | null;
      userName: string | null;
    } | null;
  } = {
    pipeline: null,
    approvedSpec: null,
  },
) {
  const task = taskRow({ id: 1, repo: REPO, issueNumber: issue.number, title: issue.title });
  const runs: RecordedRun[] = [];
  const waitingFor: (string | null)[] = [];
  const specs: {
    version: number;
    content: string;
    mermaidErrors: MermaidError[];
    questions?: SpecQuestion[] | null;
    repos?: string[] | null;
  }[] = [];
  const comments: { body: string; blockId: string }[] = [];
  const problems: string[] = [];
  const checkpoints: Uint8Array[] = [];
  const branches: { branch: string; head: string }[] = [];
  const approved: { version: number; path: string; sha: string }[] = [];
  const approvers: { by: string | null | undefined; user: ApprovalUser | null | undefined }[] = [];
  const prs: { number: number; url: string; prRepo: string | null }[] = [];
  const repoPrs: { repo: string; number: number; url: string }[] = [];
  const statusLabels: string[] = [];
  const taskRepos: TaskRepoDto[] = [];
  const pushed = new Map<string, string>();
  const prReviews: TestPrReview[] = [];
  const prRounds: PrRoundDto[] = [];
  const triages: { prRound: number; triage: TriageResult; route: PrRoute }[] = [];
  const replied: number[] = [];
  const roundSyncs = new Map<number, PrRoundSync>();
  const impl = fakeStore({
    pushedSha: async (_id, repo) => pushed.get(repo ?? '') ?? null,
    setPushedSha: async (_id, repo, sha) => void pushed.set(repo ?? '', sha),
    listPrReviews: async () => prReviews,
    listPrRounds: async () => prRounds,
    stateLog: async () => new Map(),
    prRoundInfo: async (_id, prRound) => {
      const r = prRounds.find((x) => x.prRound === prRound);
      return { override: r?.override ?? null, route: r?.route ?? null };
    },
    prReviewInput: async (_id, prRound) => {
      const round = prReviews.filter((r) => r.prRound === prRound);
      const mark = (x: { kind: PrReviewDto['kind']; kindReason: string | null }) =>
        x.kind ? { kind: x.kind, reason: x.kindReason ?? '' } : {};
      return {
        reviews: round.map((r) => ({ id: r.id, author: r.author, body: r.body, ...mark(r) })),
        comments: round
          .flatMap((r) => r.comments)
          .map((c) => ({
            id: c.id,
            path: c.path,
            line: c.line,
            author: c.author,
            body: c.body,
            earlier: c.earlier,
            ...mark(c),
          })),
        ...(roundSyncs.has(prRound) ? { sync: roundSyncs.get(prRound) } : {}),
      };
    },
    setPrRoundSync: async (_id, prRound, sync) => void roundSyncs.set(prRound, sync),
    saveTriage: async (_id, prRound, _run, triage, route) => {
      triages.push({ prRound, triage, route });
      const info = prRounds.find((x) => x.prRound === prRound);
      if (info) info.route = route;
      else prRounds.push({ prRound, route, override: null });
    },
    unpostedPrReplies: async (_id, prRound) =>
      prReviews
        .filter((r) => r.prRound === prRound)
        .flatMap((r) => r.comments)
        .filter((c) => !replied.includes(c.id))
        .map((c) => ({ id: c.id, reply: c.reply, ...targetOf(c) })),
    prRoundReviewers: async (_id, prRound) =>
      prReviews.filter((r) => r.prRound === prRound).map((r) => ({ author: r.author, ...targetOf(r) })),
    markPrReplied: async (_id, _round, id) => void replied.push(id),
    setPrEnd: async () => undefined,
    setMergedSha: async () => undefined,
    getTask: async () => ({ ...task }),
    initializeTaskBase: async (_id, branch) => {
      if (task.baseBranchInitialized === false) {
        task.baseBranch = branch;
        task.baseBranchInitialized = true;
      }
    },
    getTaskExtra: async () => ({ specChanges: 0, withRepos: null, ...extra }),
    setTaskWithRepos: async (_id, repos) => {
      extra.withRepos = repos;
    },
    setTaskPipeline: async (_id, pipeline) => {
      extra.pipeline = pipeline;
    },
    latestSpec: async () => specs.at(-1) ?? null,
    setApprovedSpec: async (_id, version, path, sha, by, user) => {
      approved.push({ version, path, sha });
      approvers.push({ by, user });
    },
    listTaskRepos: async () => taskRepos,
    listRuns: async () => [],
    listProblems: async () => [],
    setTaskPr: async (_id, number, url, prRepo = null) => void prs.push({ number, url, prRepo }),
    setStatusLabel: async (_id, label) => void statusLabels.push(label),
    setTaskRepoPr: async (_id, repo, number, url) => void repoPrs.push({ repo, number, url }),
    markInterrupted: async (_id, step) => {
      for (const r of runs)
        if (r.step === step && (r.state === 'running' || r.state === 'detached')) r.state = 'interrupted';
      return [];
    },
    detachRun: async (id) => {
      const r = runs.find((x) => x.id === id);
      if (r?.state === 'running') r.state = 'detached';
    },
    claimDetached: async (id) => {
      const r = runs.find((x) => x.id === id);
      if (r && (r.state === 'running' || r.state === 'detached')) r.state = 'running';
      return !!r && r.state === 'running';
    },
    findReconnectRun: async (_id, step) => {
      const r = runs.findLast((x) => x.step === step && (x.state === 'running' || x.state === 'detached') && x.runner);
      return r ? runDto(r) : null;
    },
    getRun: async (id) => {
      const r = runs.find((x) => x.id === id);
      return r ? { ...runDto(r), logPath: '' } : null;
    },
    previousOutcomes: async (_id, step) => runs.filter((r) => r.step === step).map((r) => r.state as RunState),
    startRun: async (r) =>
      void runs.push({
        id: r.id,
        step: r.step,
        state: 'running',
        findings: [],
        attempt: r.attempt,
        startedAt: new Date().toISOString(),
      }),
    finishRun: async (id, f) => {
      const r = runs.find((x) => x.id === id);
      if (r && r.state === 'running') Object.assign(r, f);
    },
    setRunRunner: async (id, runner) => {
      const r = runs.find((x) => x.id === id);
      if (r) r.runner = runner;
    },
    setRunWaitingFor: async (_id, text) => void waitingFor.push(text),
    latestCheckpoint: async () => null,
    listSpecVersions: async () => specs.map((s) => specVersionRow(s)),
    getSpecVersion: async (_id, version) => {
      const s = specs.find((x) => x.version === version);
      return s ? specVersionRow(s) : null;
    },
    openComments: async () => [],
    markCommentsSent: async () => undefined,
    latestProblem: async () => null,
    saveSpec: async (_id, _run, content, x = {}) => {
      if (save.delayMs) await new Promise((res) => setTimeout(res, save.delayMs));
      if (save.fails) throw new Error('The save failed.');
      specs.push({
        version: specs.length + 1,
        content,
        mermaidErrors: x.mermaidErrors ?? [],
        questions: x.questions ?? null,
        repos: x.repos ?? null,
      });
      return specs.length;
    },
    applyReplies: async () => undefined,
    addComment: async (c) => {
      comments.push(c);
      return commentRow({ blockId: c.blockId, body: c.body });
    },
    addProblem: async (_id, _run, content) => {
      problems.push(content);
      return problems.length;
    },
    saveCheckpoint: async (_id, _run, content) => checkpoints.push(content),
    setTaskBranch: async (_id, branch, head) => {
      task.branch = branch;
      task.headSha = head;
      branches.push({ branch, head });
    },
    notify: async () => undefined,
    setPrConflict: async (_id: number, base: string | null) => {
      task.prConflictBase = base;
    },
    setRunnerBusy: async () => undefined,
  });
  const store = asStore(
    new Proxy(impl, {
      get(target, prop) {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        const fn = (target as Record<string, unknown>)[prop];
        if (!fn)
          throw new Error(`The test Store has no fake for Store.${prop}. Add it to test/helpers/activities-env.ts.`);
        return fn;
      },
    }),
  );
  return {
    store,
    task,
    runs,
    waitingFor,
    specs,
    comments,
    problems,
    checkpoints,
    branches,
    approved,
    approvers,
    prs,
    repoPrs,
    statusLabels,
    extra,
    taskRepos,
    pushed,
    prReviews,
    prRounds,
    roundSyncs,
    triages,
    replied,
  };
}

export interface ActivityEnvOptions {
  issueBody?: string;
  agents?: Record<string, Agent>;
  docker?: boolean;
  runner?: Runner;
  repoLabels?: string[];
  runnerLabels?: string[];
  saveDelayMs?: number;
  saveFails?: boolean;
  github?: Partial<Pick<GitHubClient, GitHubFake>>;
  withRepos?: string[];
  pipeline?: Pipeline;
  baseBranch?: BaseBranchConfig;
  issueFieldValue?: string | null;
}

type GitHubFake =
  | 'write'
  | 'withWrite'
  | 'setStatusLabel'
  | 'comment'
  | 'upsertPullRequest'
  | 'replyToReviewComment'
  | 'requestReviewers'
  | 'pullRequestEnd'
  | 'issueSnapshot'
  | 'defaultBranchReader'
  | 'repositoryDescription';

export interface GitHubCalls {
  setStatusLabel: unknown[][];
  comment: unknown[][];
  replyToReviewComment: unknown[][];
  requestReviewers: unknown[][];
  pullRequestEnd: unknown[][];
  upsertPullRequest: { repo: string; head: string; base: string; title: string; body: string; draft: boolean }[];
}

export function recordingGitHub(o: { created?: boolean } = {}) {
  const calls: GitHubCalls = {
    setStatusLabel: [],
    comment: [],
    upsertPullRequest: [],
    replyToReviewComment: [],
    requestReviewers: [],
    pullRequestEnd: [],
  };
  const make = (
    write: boolean,
  ): Pick<
    GitHubClient,
    | 'write'
    | 'withWrite'
    | 'setStatusLabel'
    | 'comment'
    | 'replyToReviewComment'
    | 'requestReviewers'
    | 'pullRequestEnd'
    | 'upsertPullRequest'
  > =>
    fakeGitHub({
      write,
      withWrite: (w) => asGitHub(make(w)),
      setStatusLabel: async (...a) => void calls.setStatusLabel.push(a),
      comment: async (...a) => void calls.comment.push(a),
      replyToReviewComment: async (...a) => void calls.replyToReviewComment.push(a),
      requestReviewers: async (...a) => void calls.requestReviewers.push(a),
      pullRequestEnd: async (...a) => {
        calls.pullRequestEnd.push(a);
        return {
          open: true,
          mergedAt: null,
          closedAt: null,
          mergeable: true,
          mergeableState: 'clean',
          baseRef: 'main',
        };
      },
      upsertPullRequest: async (r, pr) => {
        calls.upsertPullRequest.push({ repo: r.repo, ...pr });
        const number = 6 + calls.upsertPullRequest.length;
        return { number, url: `https://github.com/${r.repo}/pull/${number}`, created: o.created ?? true };
      },
    });
  return { github: make(true), calls };
}

export async function activityEnv(opts: ActivityEnvOptions = {}) {
  let issueFieldValue = opts.issueFieldValue ?? null;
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
  const origins = new Map<string, string>([[REPO, origin]]);
  for (const [i, repo] of (opts.withRepos ?? []).entries()) {
    const o = join(dir, `origin-with-${i}.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', o]);
    git(work, 'push', '-q', o, 'main');
    origins.set(repo, o);
  }

  const runner = opts.runner ?? (opts.docker ? dockerLikeRunner() : new SimulatedRunner('test-sim', 'local', 2));
  writeFileSync(
    join(dir, 'factory.yaml'),
    [
      'publicUrl: http://localhost:8080',
      'gitAuthor: { name: Test Factory, email: factory@example.com }',
      'agent: simulated',
      'repositories:',
      `  - repo: ${REPO}`,
      `    tokenEnv: ${TOKEN_ENV}`,
      `    runsOn: [${(opts.repoLabels ?? [runner.name]).join(', ')}]`,
      ...(opts.baseBranch ? [`    baseBranch: ${JSON.stringify(opts.baseBranch)}`] : []),
      ...(opts.withRepos?.length ? ['    with:', ...opts.withRepos.map((r) => `      - ${r}`)] : []),
      'runners:',
      `  - { name: ${runner.name}, type: ${runner.type === 'docker' ? 'docker' : 'simulated'}, slots: 2, labels: [${(opts.runnerLabels ?? []).join(', ')}] }`,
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
  const baseGitHub = fakeGitHub({
    write: false,
    issueSnapshot: async () => ({ ...issue }),
    issueFieldValue: async () => issueFieldValue,
    defaultBranchReader: async () => ({
      branch: 'main',
      sha: git(work, 'rev-parse', 'HEAD').trim(),
      read: async () => null,
    }),
  });
  const github = asGitHub({ ...baseGitHub, ...opts.github });
  const mem = memoryStore(
    issue,
    { delayMs: opts.saveDelayMs, fails: opts.saveFails },
    { pipeline: opts.pipeline ?? null, approvedSpec: null },
  );
  const agents: Record<string, Agent> = { simulated: new SimulatedAgent(0), ...opts.agents };
  const mirror = new LocalGitMirror(config.dataDir, processEnv, (repo) => origins.get(repo) ?? origin);
  const pool = new RunnerPool([runner], mem.store, { labels: new Map([[runner.name, opts.runnerLabels ?? []]]) });
  const bare = createActivities({
    config,
    store: mem.store,
    ...splitGitHub(github),
    pullRequests: selectPullRequestSource(
      new SimulatedPullRequestSource(mem.store),
      new GitHubPullRequestSource(splitGitHub(github).codeHost),
    ),
    mirror,
    pool,
    agents,
    redactor: new Redactor([]),
    translator: null,
  });
  const env = new MockActivityEnvironment();
  const heartbeating = new Set([
    'commitSpec',
    'openPullRequest',
    'syncTaskBranch',
    'startEpic',
    'syncEpic',
    'mergeStoryBranch',
    'openEpicPr',
  ]);
  const activities = Object.fromEntries(
    Object.entries(bare).map(([name, activity]) => [
      name,
      heartbeating.has(name)
        ? (input: unknown) => env.run(activity as (input: unknown) => Promise<unknown>, input)
        : activity,
    ]),
  ) as unknown as typeof bare;

  const stepInput = (
    role: 'spec' | 'code',
    step: Partial<ResolvedStep> = {},
    rest: Partial<StepInput> = {},
  ): StepInput => {
    const pipeline = defaultPipeline('simulated');
    const base = role === 'spec' ? pipeline.spec : pipeline.code;
    return { taskId: 1, step: { ...base, ...step }, round: 0, findings: [], ...rest };
  };
  const heartbeats: number[] = [];
  env.on('heartbeat', () => heartbeats.push(Date.now()));
  const run = (input: StepInput): Promise<AnyStepResult> => env.run(activities.runAgentStep, input);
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
    origins,
    mirror,
    mirrorPath: mirror.path(REPO),
    mirrorPathOf: (repo: string) => mirror.path(repo),
    heartbeats,
    pool,
    config,
    run,
    stepInput,
    events,
    issue,
    setIssueFieldValue: (value: string | null) => {
      issueFieldValue = value;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
