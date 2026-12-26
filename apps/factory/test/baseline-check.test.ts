import { simulatedRunner } from './helpers/runners';
import { ActivityCancellationDetails } from '@temporalio/common';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Finding, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent, AgentContext, AgentInput, AgentResult } from '../src/agent/types';
import { Redactor } from '../src/events/log';
import { CHECK_NOT_RUN_FAILURE, SETUP_LIMIT_FAILURE } from '../src/temporal/failures';
import { activityEnv } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

const SECRET = 'project-secret';
const finding: Finding = { source: 'check', severity: 'blocking', title: 'The earlier check failed' };

interface Row {
  repo: string;
  baseSha: string;
  passed: boolean;
  findings: Finding[];
  logTail: string[];
  seconds: number;
  checkedAt: Date;
}

class CheckOnlyAgent implements Agent {
  readonly id = 'check-only';
  readonly requiredRunnerType = null;
  readonly usesWorkspaceInputs = true;
  readonly defaultImage = 'test/check-only';
  readonly inputs: AgentInput[] = [];
  constructor(readonly usesRepository: boolean) {}
  modelFor(): string | null {
    return null;
  }
  prepare: (ctx: AgentContext) => Promise<Partial<AgentResult>> = async () => ({});
  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    this.inputs.push(input);
    const given = await this.prepare(ctx);
    return {
      outcome: 'succeeded',
      summary: 'ok',
      checkpoint: null,
      outputs: {},
      findings: [],
      usage: ZERO_USAGE,
      ...given,
    };
  }
}

type Env = Awaited<ReturnType<typeof activityEnv>>;
let env: Env | null = null;
afterEach(() => {
  env?.cleanup();
  env = null;
  vi.restoreAllMocks();
});

interface SetupOptions {
  check?: boolean;
  repository?: boolean;
  exitCode?: number;
  earlier?: boolean;
  slots?: number;
  setupSeconds?: number;
  secrets?: string[];
  checkSeconds?: number;
  durationMs?: number;
}

async function setup(o: SetupOptions = {}) {
  let checks = 0;
  const runner = simulatedRunner({
    name: 'test-sim',
    slots: o.slots ?? 2,
    setupSeconds: o.setupSeconds,
    responder: (cmd) => {
      if (!cmd.join(' ').includes('/work/check/check.sh')) return { stdout: [], exitCode: 0, durationMs: 0 };
      checks++;
      return { stdout: ['line 1', `token ${SECRET}`], exitCode: o.exitCode ?? 0, durationMs: o.durationMs ?? 0 };
    },
  });
  const agent = new CheckOnlyAgent(o.repository !== false);
  const pipeline = defaultPipeline('check-only');
  const e = await activityEnv({
    agents: { 'check-only': agent },
    runner,
    pipeline: {
      ...pipeline,
      code: { ...pipeline.code, secrets: o.secrets ?? [] },
      check: o.check === false ? null : { script: 'true', source: 'c.sh', maxSeconds: o.checkSeconds ?? 60 },
    },
  });
  env = e;
  const { sha } = await e.mirror
    .fetch({ repo: 'test/demo', auth: { kind: 'token', tokenEnv: 'TEST_GITHUB_TOKEN' } })
    .then((base) => ({ sha: base.baseSha }));
  const rows = new Map<string, Row>();
  if (o.earlier !== undefined) {
    rows.set(sha, {
      repo: 'test/demo',
      baseSha: sha,
      passed: o.earlier,
      findings: o.earlier ? [] : [finding],
      logTail: [],
      seconds: 1,
      checkedAt: new Date('2026-01-01T00:00:00Z'),
    });
  }
  Object.assign(e.store.environmentChecks, {
    getBaselineCheck: async (repo: string, baseSha: string) => {
      const row = rows.get(baseSha);
      return row?.repo === repo ? row : null;
    },
    setBaselineCheck: async (row: Row) => void rows.set(row.baseSha, row),
  });
  const run = (force = false) => e.env.run(e.activities.runBaselineCheck, { taskId: 1, force });
  const runEarly = () => e.env.run(e.activities.runBaselineCheck, { taskId: 1, force: false, early: true });
  const takeSlot = () =>
    e.pool.acquire(
      new AbortController().signal,
      () => undefined,
      () => true,
      () => undefined,
      false,
    );
  const specGetsRunner = async () => {
    await e.store.runs.startRun({ id: 'spec-run', step: 'spec', role: 'spec' } as Parameters<
      typeof e.store.runs.startRun
    >[0]);
    await e.store.runs.setRunRunner('spec-run', runner.name);
  };
  return { e, run, runEarly, takeSlot, specGetsRunner, runner, rows, sha, agent, checks: () => checks };
}

describe('runBaselineCheck', () => {
  it('runs the check on the base commit and stores the result with no secret value', async () => {
    const redact = Redactor.prototype.redact;
    vi.spyOn(Redactor.prototype, 'redact').mockImplementation(function (this: Redactor, text: string) {
      return redact.call(this, text).replaceAll(SECRET, '***');
    });
    const { run, rows, sha, agent, checks } = await setup({ exitCode: 1 });
    const r = await run();
    expect(checks()).toBe(1);
    expect(agent.inputs[0]?.repository).toMatchObject({ baseSha: sha, branchTip: null });
    expect(r).toMatchObject({ result: 'failed', cached: false, baseSha: sha, baseBranch: 'main' });
    const row = rows.get(sha)!;
    expect(row).toMatchObject({ repo: 'test/demo', passed: false });
    expect(row.findings[0]).toMatchObject({ severity: 'blocking' });
    expect(row.logTail).toEqual(['line 1', 'token ***']);
    expect(JSON.stringify([row, r])).not.toContain(SECRET);
  });

  it('removes the workspace and marks the run interrupted at a shutdown during the check', async () => {
    const { e, run, runner, rows, checks } = await setup({ durationMs: 60_000 });
    const stopped = expect(run()).rejects.toMatchObject({ type: 'WorkerShutdown' });
    await vi.waitFor(() => expect(checks()).toBe(1));
    e.env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));
    await stopped;
    expect(await runner.listOrphans(new Set())).toEqual([]);
    expect(e.runs.map((r) => r.state)).toEqual(['interrupted']);
    expect(rows.size).toBe(0);
  });

  it.each([true, false])('uses a stored result (passed %s) with no run', async (passed) => {
    const { run, checks } = await setup({ earlier: passed });
    expect(await run()).toMatchObject({ result: passed ? 'passed' : 'failed', cached: true });
    expect(checks()).toBe(0);
  });

  it('force runs the check and replaces a stored failed result', async () => {
    const { run, rows, sha, checks } = await setup({ earlier: false });
    expect(await run(true)).toMatchObject({ result: 'passed', cached: false });
    expect(checks()).toBe(1);
    expect(rows.get(sha)?.passed).toBe(true);
  });

  it.each([
    { missing: 'check in the pipeline', o: { check: false } },
    { missing: 'repository of the agent', o: { repository: false } },
  ])('skips with no $missing', async ({ o }) => {
    const { run, rows, checks } = await setup(o);
    expect((await run()).result).toBe('skipped');
    expect(checks()).toBe(0);
    expect(rows.size).toBe(0);
  });
});

const prepareFails = async (): Promise<Partial<AgentResult>> => ({ outcome: 'failed', error: 'no make' });

describe('a baseline check that did not run', () => {
  it.each([
    { name: 'the prepare script failed', o: {}, prepare: prepareFails, cause: 'The prepare script failed: no make' },
    { name: 'a secret is missing', o: { secrets: ['missing-secret'] }, prepare: undefined, cause: 'missing-secret' },
  ])('stores no row and gives the cause when $name', async ({ o, prepare, cause }) => {
    const { run, rows, agent } = await setup(o);
    if (prepare) agent.prepare = prepare;
    await expect(run()).rejects.toMatchObject({
      type: CHECK_NOT_RUN_FAILURE,
      nonRetryable: true,
      message: expect.stringContaining(cause),
    });
    expect(rows.size).toBe(0);
  });

  it('stores no row when the time limit of the step passes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { run, rows, agent } = await setup();
      let started = false;
      agent.prepare = (ctx) => {
        started = true;
        ctx.onSetup?.('ready');
        return new Promise((_resolve, reject) => ctx.signal.addEventListener('abort', () => reject(new Error('end'))));
      };
      const result = expect(run()).rejects.toMatchObject({
        type: CHECK_NOT_RUN_FAILURE,
        nonRetryable: true,
        message: expect.stringContaining('above the time limit'),
      });
      await vi.waitFor(() => expect(started).toBe(true));
      await vi.advanceTimersByTimeAsync((defaultPipeline('check-only').code.maxSeconds + 1) * 1000);
      await result;
      expect(rows.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('redacts a secret value in the cause', async () => {
    const redact = Redactor.prototype.redact;
    vi.spyOn(Redactor.prototype, 'redact').mockImplementation(function (this: Redactor, text: string) {
      return redact.call(this, text).replaceAll(SECRET, '***');
    });
    const { run, agent } = await setup();
    agent.prepare = async () => ({ outcome: 'failed', error: `bad token ${SECRET}` });
    const error = await run().then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toContain('bad token ***');
    expect(error?.message).not.toContain(SECRET);
  });

  it('runs the check at the next call with no force', async () => {
    const { e, run, rows, sha, agent, checks } = await setup();
    agent.prepare = prepareFails;
    await expect(run()).rejects.toMatchObject({ type: CHECK_NOT_RUN_FAILURE });
    agent.prepare = async () => ({});
    await expect(run()).resolves.toMatchObject({ result: 'passed', cached: false });
    expect(checks()).toBe(1);
    expect(rows.get(sha)?.passed).toBe(true);
    expect(e.runs.map((r) => r.kind)).toEqual(['baseline', 'baseline']);
  });

  it('keeps the earlier row when a forced check does not run', async () => {
    const { run, rows, sha, agent } = await setup({ earlier: true });
    agent.prepare = prepareFails;
    await expect(run(true)).rejects.toMatchObject({ type: CHECK_NOT_RUN_FAILURE });
    expect(rows.get(sha)).toMatchObject({ passed: true, seconds: 1 });
  });

  it.each([
    { name: 'the prepare script failed', o: {}, prepare: prepareFails },
    { name: 'a secret is missing', o: { secrets: ['missing-secret'] }, prepare: undefined },
  ])('has no text about a merge in the run when $name', async ({ o, prepare }) => {
    const { e, run, agent } = await setup(o);
    if (prepare) agent.prepare = prepare;
    await expect(run()).rejects.toMatchObject({ type: CHECK_NOT_RUN_FAILURE });
    const recorded = e.runs[0]!;
    expect(recorded.kind).toBe('baseline');
    expect(JSON.stringify([recorded.summary, recorded.error, recorded.findings])).not.toMatch(
      /merge|failed on the base/,
    );
  });

  it('stores a failed row for a check script above its own limit', async () => {
    const { run, rows, sha } = await setup({ checkSeconds: 0.05, durationMs: 60_000 });
    await expect(run()).resolves.toMatchObject({ result: 'failed' });
    expect(rows.get(sha)?.findings[0]?.title).toBe('The check went above the time limit of 0.05 s');
  });
});

describe('the early baseline check', () => {
  it('asks for a runner slot only after the spec run of the task has one', async () => {
    const { e, runEarly, takeSlot, specGetsRunner, checks } = await setup({ slots: 1 });
    const waits = vi.spyOn(e.store.runs, 'hasSpecRunner');
    const early = runEarly();
    await vi.waitFor(() => expect(waits).toHaveBeenCalled());
    expect(e.runs).toEqual([]);
    const lease = await takeSlot();
    await specGetsRunner();
    expect(checks()).toBe(0);
    await lease.release();
    await expect(early).resolves.toMatchObject({ result: 'passed', cached: false });
    expect(checks()).toBe(1);
  });

  it('stops at a cancel during the wait, with no run', async () => {
    const { e, runEarly, checks } = await setup();
    const waits = vi.spyOn(e.store.runs, 'hasSpecRunner');
    const early = runEarly();
    await vi.waitFor(() => expect(waits).toHaveBeenCalled());
    e.env.cancel('CANCELLED');
    await expect(early).rejects.toThrow('Stopped by a person.');
    expect(e.runs).toEqual([]);
    expect(checks()).toBe(0);
  });

  it('returns a stored result with no wait for the spec run', async () => {
    const { runEarly, checks } = await setup({ earlier: true });
    await expect(runEarly()).resolves.toMatchObject({ result: 'passed', cached: true });
    expect(checks()).toBe(0);
  });

  it('runs one new check only when the base branch moved', async () => {
    const { e, run, specGetsRunner, runEarly, sha, checks } = await setup();
    await specGetsRunner();
    await runEarly();
    await expect(run()).resolves.toMatchObject({ cached: true, baseSha: sha });
    expect(checks()).toBe(1);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-C', e.origin, ...args], {
        encoding: 'utf8',
      }).trim();
    const moved = git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Move the base');
    git('update-ref', 'refs/heads/main', moved);
    await expect(run()).resolves.toMatchObject({ cached: false, baseSha: moved });
    expect(checks()).toBe(2);
  });

  it('does not count the wait for a slot in the time limit of the step', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { run, takeSlot, rows, sha } = await setup({ slots: 1 });
      const lease = await takeSlot();
      const result = run();
      await vi.advanceTimersByTimeAsync((defaultPipeline('check-only').code.maxSeconds + 60) * 1000);
      expect(rows.size).toBe(0);
      await lease.release();
      await expect(result).resolves.toMatchObject({ result: 'passed' });
      expect(rows.get(sha)?.passed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives an error and stores no row when the setup of the workspace does not end', async () => {
    const { run, runner, rows } = await setup({ setupSeconds: 0.05 });
    vi.spyOn(runner, 'start').mockImplementation(
      (_spec, _emit, signal) =>
        new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    await expect(run()).rejects.toMatchObject({
      type: SETUP_LIMIT_FAILURE,
      message: expect.stringMatching(/runner test-sim did not end in 0.05 seconds. Phase: /),
    });
    expect(rows.size).toBe(0);
  });
});
