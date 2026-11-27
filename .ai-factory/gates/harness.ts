/**
 * The harness of the gate tests. Only a person changes the files in this folder. See "Dogfooding" in docs/DECISIONS.md.
 *
 * The harness builds the worker as main.ts does: the real workflow, the real activities, the real parsers of
 * factory.yaml and pipeline.yaml, the simulated agent, the simulated runner, and the real Git mirror.
 * Only the two outside systems are fakes: GitHub (the issue and the files of the default branch) and PostgreSQL.
 *
 * The tests see the task only through the stable interface of the workflow:
 * - the workflow type "taskWorkflow", the signal names, and the query "state";
 * - the activity names and their inputs and results. Temporal keeps them in the history of each task,
 *   so a refactor cannot change them;
 * - the text of pipeline.yaml and factory.yaml;
 * - the Agent and Runner interfaces.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import type { WorkflowHandle } from '@temporalio/client';
import { type Finding, type TaskState, ZERO_USAGE } from '@ai-factory/shared';
import { SimulatedAgent } from '../../apps/factory/src/agent/simulated';
import type { Agent, AgentContext, AgentInput, AgentResult, IssueSnapshot } from '../../apps/factory/src/agent/types';
import { loadConfig } from '../../apps/factory/src/config';
import { Redactor } from '../../apps/factory/src/events/log';
import { GitMirror } from '../../apps/factory/src/git/mirror';
import { RunnerPool } from '../../apps/factory/src/runner/pool';
import { SimulatedRunner } from '../../apps/factory/src/runner/simulated';
import type { ExecOptions, FileBundle, Runner, Workspace, WorkspaceSpec } from '../../apps/factory/src/runner/types';
import { createActivities } from '../../apps/factory/src/temporal/activities';

const REPO = 'gate/demo';
const TOKEN_ENV = 'GATE_GITHUB_TOKEN';
const WORKFLOWS = fileURLToPath(new URL('../../apps/factory/src/temporal/workflows.ts', import.meta.url));
const enc = new TextEncoder();

// The environment of the test file

let env: TestWorkflowEnvironment | null = null;
let bundle: Promise<WorkflowBundleWithSourceMap> | null = null;
const cleanups: (() => Promise<void> | void)[] = [];

/** Starts the Temporal test server for one test file. Call it at the top level of the file. */
export function useGateEnvironment(): void {
  beforeAll(async () => {
    try {
      Runtime.install({ logger: new DefaultLogger('WARN') });
    } catch {
      // Installed by an earlier call in the same process.
    }
    env = await TestWorkflowEnvironment.createTimeSkipping();
    bundle = bundleWorkflowCode({ workflowsPath: WORKFLOWS, logger: new DefaultLogger('WARN') });
    await bundle;
  }, 180_000);
  afterAll(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
    await env?.teardown();
    env = null;
  });
}

// Test agents

/** What a scripted run returns. The harness adds the missing fields. */
export type Script = (input: AgentInput) => Partial<AgentResult> & { delayMs?: number };

/** An agent with no repository that returns the result of a script. Use it as the agent "gate-scripted" in pipeline.yaml. */
export class ScriptedAgent implements Agent {
  readonly id = 'gate-scripted';
  readonly needsRepository = false;
  readonly defaultImage = 'gate/scripted';
  constructor(private readonly script: Script) {}

  /** The gate agents use no model. The run saves no model name. */
  modelFor(): string | null {
    return null;
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { delayMs, ...r } = this.script(input);
    if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
    if (ctx.signal.aborted) throw new Error('aborted');
    return { outcome: 'succeeded', summary: 'Scripted result.', checkpoint: null, outputs: {}, findings: [], usage: ZERO_USAGE, ...r };
  }
}

/** A spec result for a scripted spec step. */
export const specOutput = (text = '# Spec\n\nR1: do the work.\n'): Partial<AgentResult> => ({ outputs: { 'out/spec.md': enc.encode(text) } });

/**
 * A code agent that makes real Git commits in a copy of the task branch.
 * Use it as the agent "gate-git" in pipeline.yaml. The function gives the files to write in each run.
 */
export class GitEditAgent implements Agent {
  readonly id = 'gate-git';
  readonly needsRepository = true;
  readonly defaultImage = 'gate/git';
  constructor(private readonly edits: (input: AgentInput) => Record<string, string>) {}

  /** The gate agents use no model. The run saves no model name. */
  modelFor(): string | null {
    return null;
  }

  async run(input: AgentInput): Promise<AgentResult> {
    const r = input.repository;
    if (!r) throw new Error('The factory gave no repository to an agent with needsRepository.');
    const dir = mkdtempSync(join(tmpdir(), 'gate-agent-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: join(dir, 'repo'), stdio: ['ignore', 'pipe', 'pipe'] });
      writeFileSync(join(dir, 'in.bundle'), r.bundle);
      execFileSync('git', ['init', '-q', join(dir, 'repo')]);
      git('fetch', '-q', join(dir, 'in.bundle'), `+refs/remotes/origin/${r.defaultBranch}:refs/remotes/origin/${r.defaultBranch}`);
      if (r.branchTip) git('fetch', '-q', join(dir, 'in.bundle'), `+refs/heads/${r.branch}:refs/heads/${r.branch}`);
      git('checkout', '-q', '-B', r.branch, r.branchTip ? `refs/heads/${r.branch}` : `refs/remotes/origin/${r.defaultBranch}`);
      const edits = this.edits(input);
      for (const [path, content] of Object.entries(edits)) {
        mkdirSync(dirname(join(dir, 'repo', path)), { recursive: true });
        writeFileSync(join(dir, 'repo', path), content);
      }
      git('add', '-A');
      git('-c', 'user.name=Gate Agent', '-c', 'user.email=gate@example.com', 'commit', '-q', '--allow-empty', '-m', `Round ${input.round}`);
      git('bundle', 'create', '-q', join(dir, 'out.bundle'), `refs/heads/${r.branch}`);
      return {
        outcome: 'succeeded',
        summary: `Changed ${Object.keys(edits).join(', ') || 'no files'}.`,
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

/** A simulated runner that says that it is a Docker runner. The factory gives agents with a repository only to Docker runners. */
class LocalRunner implements Runner {
  readonly type = 'docker';
  readonly host = 'local';
  private readonly inner: SimulatedRunner;
  constructor(
    readonly name: string,
    readonly slots: number,
  ) {
    this.inner = new SimulatedRunner(name, 'local', slots);
  }
  start(spec: WorkspaceSpec, emit: Parameters<Runner['start']>[1]) {
    return this.inner.start(spec, emit);
  }
  copyIn(ws: Workspace, files: FileBundle) {
    return this.inner.copyIn(ws, files);
  }
  exec(ws: Workspace, cmd: string[], opts: ExecOptions) {
    return this.inner.exec(ws, cmd, opts);
  }
  copyOut(ws: Workspace, paths: string[]) {
    return this.inner.copyOut(ws, paths);
  }
  remove(ws: Workspace) {
    return this.inner.remove(ws);
  }
  listOrphans(active: Set<string>) {
    return this.inner.listOrphans(active);
  }
  health() {
    return this.inner.health();
  }
  /** The simulated agent writes its result files with this method. */
  writeFile(ws: Workspace, path: string, content: Uint8Array) {
    this.inner.writeFile(ws, path, content);
  }
}

// The fake of PostgreSQL

/** Store methods that only change what the dashboard shows. The harness ignores them. */
const IGNORED = new Set([
  'notify',
  'setStatusLabel',
  'setRunRunner',
  'markCommentsSent',
  'applyReplies',
  'addComment',
  'setTaskRepoBranch',
  'setTaskRepoPr',
  'setTaskPr',
  'setRunnerBusy',
  'setRunWaitingFor',
]);

/**
 * The data of one task in memory. A Store method that is not here and not in IGNORED stops the test
 * with a clear error: a person must then add it to the harness.
 */
function memoryStore(task: { id: number; repo: string; issueNumber: number; title: string }, onError: (e: Error) => void) {
  const t = { ...task, branch: null as string | null, headSha: null as string | null, state: 'queued' as TaskState, statusLabel: null };
  const extra = { pipeline: null as unknown, specChanges: 0, approvedSpec: null as { version: number; path: string; sha: string } | null };
  const specs: { version: number; content: string; baseSha: string | null; runId: string; createdAt: string; mermaidErrors: unknown[] }[] = [];
  const checkpoints: { version: number; content: Uint8Array }[] = [];
  const runs: { id: string; step: string; state: string }[] = [];
  const problems: { id: number; content: string; action: string | null; instruction: string | null }[] = [];
  const impl: Record<string, (...a: never[]) => Promise<unknown>> = {
    async getTask(id: number) {
      return id === t.id ? { ...t } : null;
    },
    async setTaskState(_id: number, s: { state: TaskState }) {
      t.state = s.state;
    },
    async getTaskExtra() {
      return { ...extra };
    },
    async setTaskPipeline(_id: number, p: unknown) {
      extra.pipeline = JSON.parse(JSON.stringify(p));
    },
    async setSpecChanges(_id: number, n: number) {
      extra.specChanges = n;
    },
    async setApprovedSpec(_id: number, version: number, path: string, sha: string) {
      extra.approvedSpec = { version, path, sha };
    },
    async setTaskBranch(_id: number, branch: string, headSha: string) {
      t.branch = branch;
      t.headSha = headSha;
    },
    async listTaskRepos() {
      return [];
    },
    async latestSpec() {
      const s = specs.at(-1);
      return s ? { version: s.version, content: s.content } : null;
    },
    async saveSpec(_id: number, runId: string, content: string, x: { baseSha?: string | null; mermaidErrors?: unknown[] } = {}) {
      const version = specs.length + 1;
      specs.push({ version, content, baseSha: x.baseSha ?? null, runId, createdAt: new Date().toISOString(), mermaidErrors: x.mermaidErrors ?? [] });
      return version;
    },
    async listSpecVersions() {
      return specs.map((s) => ({ ...s }));
    },
    async openComments() {
      return [];
    },
    async latestCheckpoint() {
      return checkpoints.at(-1) ?? null;
    },
    async saveCheckpoint(_id: number, _runId: string, content: Uint8Array) {
      checkpoints.push({ version: checkpoints.length + 1, content });
      return checkpoints.length;
    },
    async markInterrupted() {
      return [];
    },
    async previousOutcomes(_id: number, step: string) {
      return runs.filter((r) => r.step === step).map((r) => r.state);
    },
    async startRun(r: { id: string; step: string }) {
      runs.push({ id: r.id, step: r.step, state: 'running' });
    },
    async finishRun(id: string, f: { state: string }) {
      const r = runs.find((x) => x.id === id);
      if (r && r.state === 'running') r.state = f.state;
    },
    async listRuns() {
      return [];
    },
    async addProblem(_id: number, _runId: string, content: string) {
      problems.push({ id: problems.length + 1, content, action: null, instruction: null });
      return problems.length;
    },
    async listProblems() {
      return problems.map((p) => ({ ...p }));
    },
    async latestProblem() {
      return problems.at(-1) ?? null;
    },
    async resolveProblem(_id: number, action: string, instruction: string | null) {
      const p = problems.at(-1);
      if (p && p.action === null) Object.assign(p, { action, instruction });
    },
  };
  return new Proxy(impl, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      if (IGNORED.has(prop)) return async () => undefined;
      return async () => {
        const e = new Error(`The gate harness has no fake for Store.${prop}. A person must add it to .ai-factory/gates/harness.ts.`);
        onError(e);
        throw e;
      };
    },
  });
}

// The task

export interface GateOptions {
  /** The text of .ai-factory/pipeline.yaml on the default branch. */
  pipeline: string;
  /** The issue text. */
  issueBody?: string;
  /** The script of the agent "gate-scripted". */
  script?: Script;
  /** The files of the agent "gate-git" for each run. */
  gitEdits?: (input: AgentInput) => Record<string, string>;
  /** More files of the default branch. */
  files?: Record<string, string>;
}

export interface ActivityCall {
  name: string;
  input: any;
  result?: any;
  error?: string;
}

export interface GateTask {
  /** All activity calls in the order of their end. */
  calls: ActivityCall[];
  /** The task states in the order that the workflow recorded them. */
  states(): TaskState[];
  /** The calls of one activity. */
  callsOf(name: string): ActivityCall[];
  /** The agent runs of one role ("spec", "code", "review", "qa"). */
  runs(role: string): ActivityCall[];
  signal(name: string, arg?: unknown): Promise<void>;
  /** Waits until the state comes the n-th time. */
  waitState(state: TaskState, n?: number): Promise<void>;
  /** Waits so that the workflow can handle the last signals. */
  settle(ms?: number): Promise<void>;
  /** Waits for the end of the workflow. */
  result(): Promise<{ draft: boolean; rounds: number; openFindings: number; cancelled?: boolean }>;
}

/** Starts one task of the factory and returns a driver. The harness removes the task at the end of the file. */
export async function startTask(o: GateOptions): Promise<GateTask> {
  if (!env || !bundle) throw new Error('Call useGateEnvironment() at the top level of the test file.');
  const testEnv = env;
  const harnessErrors: Error[] = [];
  const onError = (e: Error) => harnessErrors.push(e);

  // The origin repository: the default branch of GitHub.
  const dir = mkdtempSync(join(tmpdir(), 'factory-gate-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin');
  const files: Record<string, string> = {
    'README.md': '# Demo\n',
    '.ai-factory/pipeline.yaml': o.pipeline,
    '.ai-factory/check.sh': '#!/bin/sh\nexit 0\n',
    '.ai-factory/gates/example.gate.ts': '// A gate test.\n',
    '.github/workflows/ci.yml': 'name: ci\n',
    ...o.files,
  };
  execFileSync('git', ['init', '-q', '-b', 'main', origin]);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(origin, path)), { recursive: true });
    writeFileSync(join(origin, path), content);
  }
  const og = (...args: string[]) => execFileSync('git', args, { cwd: origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  og('add', '-A');
  og('-c', 'user.name=Gate', '-c', 'user.email=gate@example.com', 'commit', '-q', '-m', 'Initial commit');

  // factory.yaml, read by the real parser.
  writeFileSync(
    join(dir, 'factory.yaml'),
    [
      'publicUrl: http://localhost:8080',
      'gitAuthor: { name: Gate Factory, email: factory@example.com }',
      'agent: simulated',
      'repositories:',
      `  - repo: ${REPO}`,
      `    tokenEnv: ${TOKEN_ENV}`,
      // Both runners have the label: gate-git needs the Docker runner gate-local, the other agents can take gate-sim.
      '    runsOn: [gate]',
      'runners:',
      '  - { name: gate-sim, type: simulated, slots: 4, labels: [gate] }',
      '  - { name: gate-local, type: docker, slots: 4, labels: [gate] }',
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
    title: 'Gate task',
    body: o.issueBody ?? 'Do the work.',
    url: `https://github.com/${REPO}/issues/1`,
    comments: [],
    readAt: new Date().toISOString(),
  };
  const github = {
    write: false,
    async issueSnapshot() {
      return { ...issue, readAt: new Date().toISOString() };
    },
    async defaultBranchReader() {
      const sha = og('rev-parse', 'HEAD').trim();
      return {
        sha,
        read: async (path: string) => {
          try {
            return og('show', `${sha}:${path}`);
          } catch {
            return null;
          }
        },
      };
    },
  };

  const store = memoryStore({ id: 1, repo: REPO, issueNumber: 1, title: issue.title }, onError);
  const runners: Runner[] = [new SimulatedRunner('gate-sim', 'local', 4), new LocalRunner('gate-local', 4)];
  const agents: Record<string, Agent> = {
    simulated: new SimulatedAgent(0),
    'gate-scripted': new ScriptedAgent(o.script ?? (() => ({}))),
    'gate-git': new GitEditAgent(o.gitEdits ?? (() => ({}))),
  };
  const deps = {
    config,
    store,
    github,
    tracker: github,
    codeHost: github,
    mirror: new GitMirror(config.dataDir, processEnv, () => origin),
    pool: new RunnerPool(runners, store as never),
    agents,
    redactor: new Redactor([]),
  };
  const real = createActivities(deps as unknown as Parameters<typeof createActivities>[0]) as unknown as Record<
    string,
    (input: unknown) => Promise<unknown>
  >;

  // Each activity call goes to the log: the name, the input, and the result.
  const calls: ActivityCall[] = [];
  const activities: Record<string, (input: unknown) => Promise<unknown>> = {};
  for (const [name, fn] of Object.entries(real)) {
    activities[name] = async (input: unknown) => {
      try {
        const result = await fn(input);
        calls.push({ name, input, result });
        return result;
      } catch (err) {
        calls.push({ name, input, error: (err as Error).message });
        throw err;
      }
    };
  }

  const taskQueue = `gate-${Math.random().toString(36).slice(2)}`;
  const worker = await Worker.create({
    connection: testEnv.nativeConnection,
    taskQueue,
    workflowBundle: await bundle,
    activities,
    maxHeartbeatThrottleInterval: '100ms',
    defaultHeartbeatThrottleInterval: '100ms',
  });
  const running = worker.run();
  const handle: WorkflowHandle = await testEnv.client.workflow.start('taskWorkflow', {
    taskQueue,
    workflowId: `gate-${taskQueue}`,
    args: [{ taskId: 1 }],
  });
  cleanups.push(async () => {
    await handle.terminate('The gate test ended.').catch(() => undefined);
    worker.shutdown();
    await running.catch(() => undefined);
  });

  // After the PR the workflow waits for the merge. result() merges the PR, and states() does not show this end.
  let mergeAt: number | null = null;
  const states = () =>
    calls
      .slice(0, mergeAt ?? calls.length)
      .filter((c) => c.name === 'recordState' && !c.error)
      .map((c) => c.input.state as TaskState);
  const failIfBroken = () => {
    if (harnessErrors.length) throw harnessErrors[0];
  };
  return {
    calls,
    states,
    callsOf: (name) => calls.filter((c) => c.name === name),
    runs: (role) => calls.filter((c) => c.name === 'runAgentStep' && c.input.step.role === role),
    signal: async (name, arg) => {
      failIfBroken();
      await (arg === undefined ? handle.signal(name) : handle.signal(name, arg));
    },
    waitState: async (state, n = 1) => {
      const seen = () => states().filter((s) => s === state).length >= n;
      for (let i = 0; i < 1200 && !seen(); i++) {
        failIfBroken();
        // A final state: a state that did not come yet never comes. Do not call handle.result() here:
        // the time-skipping test server then moves the time forward, and the activities time out.
        if (['pr_ready', 'cancelled'].includes(states().at(-1) ?? '')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      if (!seen()) throw new Error(`The state ${state} did not come ${n} times. States: ${states().join(', ')}`);
    },
    settle: async (ms = 1500) => {
      await new Promise((r) => setTimeout(r, ms));
      failIfBroken();
    },
    result: async () => {
      // Do not call handle.result() while the workflow waits for the PR: the test server then skips the time to the
      // timeout of the workflow.
      for (let i = 0; i < 1200; i++) {
        failIfBroken();
        const last = states().at(-1);
        if (last === 'pr_ready') {
          mergeAt = calls.length;
          await handle.signal('prEvent', { kind: 'merged' });
          break;
        }
        if (last === 'cancelled') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const r = await Promise.race([
        handle.result(),
        new Promise<never>((_, reject) => {
          const timer = setInterval(() => {
            if (harnessErrors.length) {
              clearInterval(timer);
              reject(harnessErrors[0]);
            }
          }, 50);
          setTimeout(() => clearInterval(timer), 60_000);
        }),
      ]);
      return r as Awaited<ReturnType<GateTask['result']>>;
    },
  };
}

/** The blocking findings in a list. */
export const blockingOf = (findings: Finding[] | undefined) => (findings ?? []).filter((f) => f.severity === 'blocking');
