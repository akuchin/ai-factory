import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrEvent } from '../src/domain/pr';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { installTestRuntime } from './helpers/temporal-runtime';
import { workflowBundle } from './helpers/workflow-bundle';
import { signalsHandled, workflowIdle } from './helpers/workflow-idle';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { type Finding, LEGACY_PIPELINE, type Pipeline, type TaskState } from '@ai-factory/shared';
import type { StepInput, StepResult } from '../src/temporal/activities';
import type { SyncTaskResult } from '../src/temporal/sync';
import type { BaselineCheckResult } from '../src/temporal/baseline-check';
import type { AnyStepInput } from './helpers/step-types';
import {
  approveSpecSignal,
  cancelSignal,
  prEventSignal,
  requestChangesSignal,
  fixChecksSignal,
  resolveConflictSignal,
  resolveProblemSignal,
  retrySignal,
  stopSignal,
} from '../src/temporal/signals';
import { CHECK_NOT_RUN_FAILURE, INFRA_FAILURE, SETUP_LIMIT_FAILURE } from '../src/temporal/failures';
import { taskWorkflow } from '../src/temporal/workflows';
import { DEFAULT_EPIC, defaultPipeline } from './helpers/defaults';

type Behavior = (input: StepInput, call: number) => Promise<StepResult> | StepResult;

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  installTestRuntime();
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await env?.teardown();
});

const ok = (step: string, findings: Finding[] = [], extra: Partial<StepResult> = {}): StepResult => ({
  step,
  outcome: 'succeeded',
  summary: 'ok',
  findings,
  ...extra,
});
const PROJECT_CHECK = { script: 'true', source: '.ai-factory/check.sh', maxSeconds: 60 };
const blocking: Finding = { source: 'review', severity: 'blocking', title: 'bug' };
const checkFinding: Finding = { source: 'check', severity: 'blocking', title: 'The check failed with exit code 1' };

type Signal =
  | 'stop'
  | 'retry'
  | 'cancel'
  | 'requestChanges'
  | { approve: number; user?: { providerId: string; sub: string; name: string }; repos?: string[] }
  | { resolve: 'change_spec' | 'continue'; instruction?: string }
  | { pr: PrEvent }
  | { conflict: 'person' | 'poller' }
  | 'fixChecks';

interface Driver {
  signal: (s: Signal) => Promise<void>;
  waitState: (s: TaskState, n?: number) => Promise<void>;
  accepts: () => number;
  syncCount: () => number;
  delivered: () => Promise<void>;
  idle: (openActivities?: number) => Promise<void>;
}

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function runWorkflow(
  behaviors: Partial<Record<string, Behavior>>,
  drive?: (h: Driver) => Promise<void>,
  opts: {
    pipeline?: Partial<Pipeline>;
    pipelineErrors?: number;
    refreshErrors?: number;
    roundRefresh?: (n: number) => { ok: true; changed: boolean } | { ok: false; error: string };
    prErrors?: number;
    slowState?: TaskState;
    acceptRecommended?: boolean;
    actErrors?: Partial<Record<'recordDecision' | 'acceptRecommended', number>>;
    autoMerge?: boolean;
    prConflicts?: number;
    prEnded?: 'merged' | 'closed';
    override?: 'spec' | 'code';
    translateThrows?: boolean;
    sync?: (call: number, checkedTips: Record<string, string>) => SyncTaskResult | Promise<SyncTaskResult>;
    story?: boolean;
    conflictMark?: boolean;
    ciContext?: boolean;
    noChecks?: boolean;
    onFailed?: (error: string) => void;
    baseline?: (call: number, force: boolean) => Partial<BaselineCheckResult>;
    early?: () => Promise<Partial<BaselineCheckResult>>;
    gateRun?: () => Promise<Partial<BaselineCheckResult>>;
  } = {},
) {
  const states: { state: TaskState; step: string | null; round: number; atMs: number }[] = [];
  const calls: AnyStepInput[] = [];
  const counts: Record<string, number> = {};
  const commits: number[] = [];
  const translated: number[] = [];
  const approvals: (string | null)[] = [];
  const users: unknown[] = [];
  const repoLists: unknown[] = [];
  const gitLimits: { startToCloseMs: number | undefined; heartbeatMs: number | undefined }[] = [];
  const otherLimits: number[] = [];
  const recordLimits = () => {
    const { info } = Context.current();
    gitLimits.push({ startToCloseMs: info.startToCloseTimeoutMs, heartbeatMs: info.heartbeatTimeoutMs });
  };
  const signalSent = gate();
  let accepts = 0;
  const decisions: { action: string; instruction: string | null; specChanges: number }[] = [];
  const taskQueue = `test-${Math.random().toString(36).slice(2)}`;
  let specVersion = 0;
  let pipelineErrors = opts.pipelineErrors ?? 0;
  let refreshErrors = opts.refreshErrors ?? 0;
  let refreshes = 0;
  let roundRefreshes = 0;
  const refreshCalls: { when: string; after: number }[] = [];
  let prErrors = opts.prErrors ?? 0;
  const actErrors = { ...opts.actErrors };
  const failAct = (name: 'recordDecision' | 'acceptRecommended') => {
    const left = actErrors[name] ?? 0;
    if (left <= 0) return;
    actErrors[name] = left - 1;
    throw ApplicationFailure.nonRetryable('The database is not available');
  };
  let prConflicts = opts.prConflicts ?? 0;
  const prCalls: { prRound?: number; overwrite?: boolean }[] = [];
  const prRounds: { prRound: number; reviewIds: number[] }[] = [];
  const answers: number[] = [];
  const ciRounds: { prRound: number; names: string[] | null }[] = [];
  const marks: (string[] | null)[] = [];
  const notes: string[] = [];
  const events: string[] = [];
  const syncs: { round: number; prRound: number; checkedTips?: Record<string, string> }[] = [];
  const finishes: unknown[] = [];
  const baselineCalls: boolean[] = [];
  const roundSyncs: { prRound: number; result: string }[] = [];
  let slowPending = opts.slowState !== undefined;
  const pipeline: Pipeline = {
    ...defaultPipeline('simulated'),
    specApproval: 'auto',
    baselineCheck: false,
    epic: { ...DEFAULT_EPIC, autoSplit: false },
    prChecks: 'off',
    ...opts.pipeline,
  };

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    maxHeartbeatThrottleInterval: '100ms',
    defaultHeartbeatThrottleInterval: '100ms',
    workflowBundle: await workflowBundle(),
    activities: {
      async recordState(s: { state: TaskState; step: string | null; round: number; note?: string; error?: string }) {
        const { info } = Context.current();
        otherLimits.push(info.startToCloseTimeoutMs);
        states.push({ state: s.state, step: s.step, round: s.round, atMs: info.scheduledTimestampMs });
        if (s.state === 'failed' && s.error) opts.onFailed?.(s.error);
        if (s.note) notes.push(s.note);
        if (slowPending && s.state === opts.slowState) {
          slowPending = false;
          await signalSent.opened;
        }
      },
      async openPullRequest(i: { draft: boolean; prRound?: number; overwrite?: boolean }) {
        recordLimits();
        prCalls.push({ prRound: i.prRound, overwrite: i.overwrite });
        events.push('pr');
        if (prConflicts > 0 && !i.overwrite) {
          prConflicts--;
          return { note: 'conflict', conflict: 'The task branch has commits that the factory did not push.' };
        }
        if (opts.prEnded && i.prRound) return { note: 'ended', ended: opts.prEnded };
        if (prErrors > 0) {
          prErrors--;
          throw ApplicationFailure.nonRetryable('Resource not accessible by personal access token');
        }
        return { note: i.draft ? 'draft' : 'pr' };
      },
      async refreshScripts(i: { when?: 'retry' | 'round' }) {
        refreshCalls.push({ when: i.when ?? 'retry', after: events.length });
        if (i.when === 'round') return opts.roundRefresh?.(++roundRefreshes) ?? { ok: true, changed: false };
        refreshes++;
        if (refreshErrors > 0) {
          refreshErrors--;
          return { ok: false, error: '"Retry" cannot read the check and prepare scripts: no check.sh' };
        }
        return { ok: true, changed: false };
      },
      async loadPipeline() {
        if (pipelineErrors > 0) {
          pipelineErrors--;
          return { ok: false, error: 'pipeline.yaml is not correct' };
        }
        return { ok: true, pipeline };
      },
      async commitSpec(i: { version: number; by?: string; user?: unknown }) {
        recordLimits();
        users.push(i.user ?? null);
        repoLists.push((i as { repos?: string[] }).repos ?? null);
        commits.push(i.version);
        approvals.push(i.by ?? null);
        return { path: 'docs/specs/1-t.md', sha: 'abc' };
      },
      async translateSpec(i: { version: number }) {
        translated.push(i.version);
        if (opts.translateThrows) throw new Error('translation exploded');
        return { ok: true };
      },
      async acceptRecommended() {
        accepts++;
        failAct('acceptRecommended');
        return { accepted: opts.acceptRecommended ?? true };
      },
      async startPrRound(i: { prRound: number; reviewIds: number[] }) {
        prRounds.push({ prRound: i.prRound, reviewIds: i.reviewIds });
        events.push('round');
        return {
          reviewers: ['alice'],
          comments: 1,
          override: opts.override ?? null,
          conflictMark: opts.conflictMark ?? false,
        };
      },
      async startCiRound(i: { prRound: number; names: string[] | null }) {
        ciRounds.push({ prRound: i.prRound, names: i.names });
        events.push('ciRound');
        return { started: opts.ciContext ?? true, names: i.names ?? ['build'] };
      },
      async hasNoPrChecks() {
        return opts.noChecks ?? false;
      },
      async setPrChecksMark(i: { names: string[] | null }) {
        marks.push(i.names);
      },
      async savePrRoundSync(i: { prRound: number; sync: SyncTaskResult }) {
        roundSyncs.push({ prRound: i.prRound, result: i.sync.result });
        events.push('saveSync');
      },
      async answerPrRound(i: { prRound: number }) {
        answers.push(i.prRound);
        events.push('answer');
        if (opts.prEnded) return { note: 'ended', ended: opts.prEnded };
        return { note: 'replies' };
      },
      async syncTaskBranch(i: {
        round: number;
        prRound: number;
        checkedTips?: Record<string, string>;
      }): Promise<SyncTaskResult> {
        syncs.push({ round: i.round, prRound: i.prRound, checkedTips: i.checkedTips });
        events.push('sync');
        return (
          opts.sync?.(syncs.length, i.checkedTips ?? {}) ?? {
            result: 'up_to_date',
            note: 'The base branch has no new commits.',
            check: null,
            repos: [],
            tips: {},
          }
        );
      },
      async runBaselineCheck(i: { force: boolean; early?: boolean }): Promise<BaselineCheckResult> {
        if (!i.early) baselineCalls.push(i.force);
        events.push(i.early ? 'early' : 'baseline');
        const given = i.early
          ? await opts.early?.()
          : ((await opts.gateRun?.()) ?? opts.baseline?.(baselineCalls.length, i.force));
        return {
          result: 'passed',
          cached: false,
          baseSha: 'a'.repeat(40),
          baseBranch: 'main',
          checkedAt: '2026-01-01T00:00:00.000Z',
          findings: [],
          logTail: [],
          note: '',
          ...given,
        };
      },
      async finishConflictRound(i: { repos: unknown[] }) {
        finishes.push(i.repos);
        events.push('finish');
      },
      async mergeStoryBranch() {
        return { merged: true, note: 'merged into the epic branch' };
      },
      async mergeStory() {
        return { merged: true, note: 'merged into the epic branch' };
      },
      async recordDecision(d: { action: string; instruction: string | null; specChanges: number }) {
        failAct('recordDecision');
        decisions.push(d);
      },
      async runAgentStep(input: AnyStepInput) {
        calls.push(input);
        events.push(input.step.name);
        const n = (counts[input.step.name] ?? 0) + 1;
        counts[input.step.name] = n;
        const b = behaviors[input.step.name];
        const r = b ? await b(input, n) : ok(input.step.name);
        if (input.step.role === 'spec' && r.outcome === 'succeeded')
          return { mermaidErrors: 0, ...r, specVersion: ++specVersion };
        return r;
      },
    },
  });

  const workflowId = `wf-${taskQueue}`;
  let autoMerged = false;
  const result = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(taskWorkflow, {
      taskQueue,
      workflowId,
      args: [{ taskId: 1, ...(opts.story ? { story: true } : {}) }],
    });
    const send = async (s: Signal): Promise<void> => {
      if (s === 'stop') return handle.signal(stopSignal);
      if (s === 'retry') return handle.signal(retrySignal);
      if (s === 'cancel') return handle.signal(cancelSignal);
      if (s === 'requestChanges') return handle.signal(requestChangesSignal);
      if (s === 'fixChecks') return handle.signal(fixChecksSignal);
      if ('approve' in s) return handle.signal(approveSpecSignal, { version: s.approve, user: s.user, repos: s.repos });
      if ('pr' in s) return handle.signal(prEventSignal, s.pr);
      if ('conflict' in s) return handle.signal(resolveConflictSignal, { source: s.conflict });
      return handle.signal(resolveProblemSignal, { action: s.resolve, instruction: s.instruction ?? null });
    };
    if (drive) {
      await drive({
        signal: async (s) => {
          await send(s);
          signalSent.open();
        },
        delivered: () => signalsHandled(handle),
        idle: (openActivities) => workflowIdle(handle, openActivities),
        accepts: () => accepts,
        syncCount: () => syncs.length,
        waitState: async (s, n = 1) => {
          const seen = () => states.filter((x) => x.state === s).length >= n;
          for (let i = 0; i < 1200 && !seen(); i++) await new Promise((r) => setTimeout(r, 25));
          if (!seen())
            throw new Error(`State ${s} did not come ${n} times. States: ${states.map((x) => x.state).join(', ')}`);
        },
      });
    }
    if (opts.autoMerge ?? true) {
      for (let i = 0; i < 400; i++) {
        const last = states.at(-1)?.state;
        if (last === 'pr_ready') {
          autoMerged = true;
          await handle.signal(prEventSignal, { kind: 'merged' });
          signalSent.open();
          break;
        }
        if (last === 'cancelled' || last === 'merged' || last === 'pr_closed') break;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    return handle.result();
  });
  const seen = states.filter((s) => s.step !== 'sync').map((s) => s.state);
  if (autoMerged && seen.at(-1) === 'merged') seen.pop();
  return {
    result,
    states: seen,
    calls,
    counts,
    commits,
    decisions,
    approvals,
    translated,
    users,
    repoLists,
    gitLimits,
    otherLimits,
    stateTimes: states.map(({ state, atMs }) => ({ state, atMs })),
    accepts,
    prCalls,
    prRounds,
    ciRounds,
    marks,
    answers,
    syncs,
    finishes,
    baselineCalls,
    roundSyncs,
    notes,
    events,
    refreshes,
    refreshCalls,
    baselineStates: states.filter((s) => s.step === 'baseline').map((s) => s.state),
    syncStates: states.filter((s) => s.step === 'sync').map((s) => s.state),
  };
}

describe('taskWorkflow', () => {
  describe('baseline check', () => {
    const red: Partial<BaselineCheckResult> = {
      result: 'failed',
      baseSha: 'b'.repeat(40),
      baseBranch: 'main',
      findings: [{ source: 'check', severity: 'blocking', title: 'The check failed with exit code 2' }],
      logTail: ['make: *** [test] Error 2'],
    };

    it('stops a failed result before the agent, with no code run and round 0', async () => {
      let error = '';
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('failed');
          await signal('cancel');
        },
        { pipeline: { baselineCheck: true }, baseline: () => red, onFailed: (e) => (error = e) },
      );
      expect(r.counts.code).toBeUndefined();
      expect(r.counts.review).toBeUndefined();
      expect(r.baselineCalls).toEqual([false]);
      expect(r.result.rounds).toBe(0);
      expect(error).toContain('main (bbbbbbb)');
      expect(error).toContain('The check failed with exit code 2');
      expect(error).toContain('make: *** [test] Error 2');
      expect(r.states).toContain('failed');
    });

    it('runs the check again with force after Retry and starts the code run on a pass', async () => {
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('failed');
          await signal('retry');
        },
        { pipeline: { baselineCheck: true }, baseline: (n) => (n === 1 ? red : {}) },
      );
      expect(r.baselineCalls).toEqual([false, true]);
      expect(r.counts.code).toBe(1);
      expect(r.result.rounds).toBe(0);
    });

    it('stays at the stop while the result is failed', async () => {
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('failed');
          await signal('retry');
          await waitState('failed', 2);
          await signal('retry');
        },
        { pipeline: { baselineCheck: true }, baseline: (n) => (n <= 2 ? red : {}) },
      );
      expect(r.baselineCalls).toEqual([false, true, true]);
      expect(r.counts.code).toBe(1);
    });

    it.each(['passed', 'skipped'] as const)('runs once and starts the code run on the result %s', async (result) => {
      const r = await runWorkflow({}, undefined, {
        pipeline: { baselineCheck: true },
        baseline: () => ({ result }),
      });
      expect(r.baselineCalls).toEqual([false]);
      expect(r.counts.code).toBe(1);
    });

    it('does not call the activity when baselineCheck is false', async () => {
      const r = await runWorkflow({}, undefined, { pipeline: { baselineCheck: false }, baseline: () => red });
      expect(r.baselineCalls).toEqual([]);
      expect(r.counts.code).toBe(1);
    });

    it.each([
      { early: 'with', opts: {} },
      { early: 'after an error of', opts: { early: async () => Promise.reject(ApplicationFailure.nonRetryable('x')) } },
    ])('fails with the cause when the check did not run, $early the early check, and "Retry" runs it', async (c) => {
      let calls = 0;
      let error = '';
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('failed');
          await signal('retry');
        },
        {
          pipeline: { baselineCheck: true },
          ...c.opts,
          gateRun: async () => {
            if (++calls === 1)
              throw ApplicationFailure.nonRetryable('The prepare script failed: no make', CHECK_NOT_RUN_FAILURE);
            return {};
          },
          onFailed: (e) => (error = e),
        },
      );
      expect(error).toContain('The prepare script failed: no make');
      expect(r.baselineStates).toContain('failed');
      expect(calls).toBe(2);
      expect(r.counts.code).toBe(1);
    });

    it('does not run again after a spec change from a blocked code run', async () => {
      const r = await runWorkflow(
        { code: (_i, n) => (n === 1 ? { step: 'code', outcome: 'blocked', summary: 'x', findings: [] } : ok('code')) },
        async ({ signal, waitState }) => {
          await waitState('needs_spec_change');
          await signal({ resolve: 'change_spec', instruction: 'change' });
        },
        { pipeline: { baselineCheck: true } },
      );
      expect(r.counts.code).toBe(2);
      expect(r.baselineCalls).toEqual([false]);
    });
  });

  describe('early baseline check', () => {
    const on: Partial<Pipeline> = { baselineCheck: true, specApproval: 'manual' };
    const red: Partial<BaselineCheckResult> = { result: 'failed' };

    function openActivity() {
      const started = gate();
      const finish = gate();
      const run = async (events?: string[]) => {
        const ctx = Context.current();
        let done = false;
        void finish.opened.then(() => (done = true));
        started.open();
        while (!done) {
          ctx.heartbeat();
          try {
            await ctx.sleep(20);
          } catch {
            events?.push('ended');
            throw new CancelledFailure('stopped');
          }
        }
        return {};
      };
      return { started, finish, run };
    }

    it('starts during the first spec run, and the code step waits for it with no second check', async () => {
      const early = openActivity();
      let beforeEnd: number | undefined;
      const calls: string[] = [];
      const r = await runWorkflow(
        {
          spec: async () => {
            await early.started.opened;
            return ok('spec');
          },
          code: () => {
            calls.push('code');
            return ok('code');
          },
        },
        async ({ signal, waitState, idle }) => {
          await waitState('spec_review');
          await signal({ approve: 1 });
          await waitState('coding');
          await idle(1);
          beforeEnd = calls.length;
          early.finish.open();
        },
        { pipeline: on, early: () => early.run() },
      );
      expect(beforeEnd).toBe(0);
      expect(r.events.filter((e) => e === 'early' || e === 'baseline')).toEqual(['early', 'baseline']);
      expect(r.baselineCalls).toEqual([false]);
      expect(r.counts.code).toBe(1);
    });

    it('does not stop the spec after a failed result; the gate stops the task, and "Retry" uses force', async () => {
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('spec_review');
          await signal({ approve: 1 });
          await waitState('failed');
          await signal('retry');
        },
        { pipeline: on, early: async () => red, baseline: (n) => (n === 1 ? red : {}) },
      );
      expect(r.baselineStates).toContain('failed');
      expect(r.baselineCalls).toEqual([false, true]);
      expect(r.counts.code).toBe(1);
    });

    it('runs the check at the gate after an error of the early check', async () => {
      const r = await runWorkflow({}, undefined, {
        pipeline: { baselineCheck: true },
        early: async () => {
          throw ApplicationFailure.nonRetryable('No connection', SETUP_LIMIT_FAILURE);
        },
      });
      expect(r.baselineStates).not.toContain('failed');
      expect(r.events.filter((e) => e === 'early')).toHaveLength(1);
      expect(r.baselineCalls).toEqual([false]);
      expect(r.counts.code).toBe(1);
    });

    it.each(['the spec', 'the wait of the gate'])('"Cancel" during %s ends the early check first', async (when) => {
      const early = openActivity();
      const ended: string[] = [];
      const spec = gate();
      const r = await runWorkflow(
        {
          spec: async () => {
            await early.started.opened;
            return ok('spec');
          },
        },
        async ({ signal, waitState }) => {
          await early.started.opened;
          if (when === 'the spec') await waitState('spec_review');
          else {
            await waitState('spec_review');
            await signal({ approve: 1 });
            await waitState('coding');
          }
          spec.open();
          await signal('cancel');
        },
        { pipeline: on, early: () => early.run(ended) },
      );
      expect(ended).toEqual(['ended']);
      expect(r.result.cancelled).toBe(true);
      expect(r.counts.code).toBeUndefined();
    });

    it('"Stop" at the gate stops the early check, and "Retry" runs the gate', async () => {
      const early = openActivity();
      const ended: string[] = [];
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('spec_review');
          await signal({ approve: 1 });
          await waitState('coding');
          await signal('stop');
          await waitState('stopped');
          await signal('retry');
        },
        { pipeline: on, early: () => early.run(ended) },
      );
      expect(ended).toEqual(['ended']);
      expect(r.baselineStates).toContain('stopped');
      expect(r.events.filter((e) => e === 'early')).toHaveLength(1);
      expect(r.baselineCalls).toEqual([false]);
      expect(r.counts.code).toBe(1);
    });

    it.each(['stop', 'cancel'] as const)('"%s" ends the check that the gate runs', async (signalName) => {
      const check = openActivity();
      const ended: string[] = [];
      let calls = 0;
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await check.started.opened;
          await signal(signalName);
          if (signalName === 'stop') {
            await waitState('stopped');
            await signal('retry');
          }
        },
        {
          pipeline: { baselineCheck: true },
          early: async () => {
            throw ApplicationFailure.nonRetryable('No connection');
          },
          baseline: () => ({}),
          gateRun: () => (++calls === 1 ? check.run(ended) : Promise.resolve({})),
        },
      );
      expect(ended).toEqual(['ended']);
      expect(r.counts.code).toBe(signalName === 'stop' ? 1 : undefined);
    });
  });

  describe('setup limit of a workspace', () => {
    const limit = () => {
      throw ApplicationFailure.nonRetryable('The setup of the workspace did not end. Phase: x.', SETUP_LIMIT_FAILURE);
    };

    it('starts the step again one time with no person', async () => {
      const r = await runWorkflow({ code: (_i, n) => (n === 1 ? limit() : ok('code')) });
      expect(r.counts.code).toBe(2);
      expect(r.states).not.toContain('failed');
    });

    it('fails after the second limit, and "Retry" gives two new runs', async () => {
      let error = '';
      let runs = 0;
      const r = await runWorkflow(
        { code: (_i, n) => (n <= 3 ? limit() : ok('code')) },
        async ({ signal, waitState }) => {
          await waitState('failed');
          runs = 1;
          await signal('retry');
        },
        { onFailed: (e) => (error = e) },
      );
      expect(runs).toBe(1);
      expect(error).toContain('Phase: x.');
      expect(r.counts.code).toBe(4);
      expect(r.states.filter((s) => s === 'failed')).toHaveLength(1);
    });

    const upToDate: SyncTaskResult = { result: 'up_to_date', note: 'no news', check: null, repos: [], tips: {} };

    it('starts a sync of the task branch again one time with no person', async () => {
      const r = await runWorkflow({}, ({ waitState }) => waitState('pr_ready'), {
        sync: (n) => (n === 1 ? limit() : upToDate),
      });
      expect(r.syncs).toHaveLength(2);
      expect(r.syncStates).not.toContain('failed');
    });

    it('starts the baseline check of the gate again one time with no person', async () => {
      let runs = 0;
      const r = await runWorkflow({}, ({ waitState }) => waitState('pr_ready'), {
        pipeline: { baselineCheck: true },
        gateRun: async () => (++runs === 1 ? limit() : {}),
      });
      expect(r.baselineCalls).toEqual([false, false]);
      expect(r.baselineStates).not.toContain('failed');
    });

    it.each(['stop', 'cancel'] as const)('"%s" during the first sync prevents the second call', async (signalName) => {
      const started = gate();
      const finish = gate();
      let atEnd = 0;
      const r = await runWorkflow(
        {},
        async ({ signal, delivered, waitState, syncCount }) => {
          await started.opened;
          await signal(signalName);
          await delivered();
          finish.open();
          await waitState(signalName === 'stop' ? 'failed' : 'cancelled');
          atEnd = syncCount();
          if (signalName === 'stop') await signal('cancel');
        },
        {
          sync: async (n) => {
            if (n > 1) return upToDate;
            started.open();
            await finish.opened;
            return limit();
          },
        },
      );
      expect(atEnd).toBe(1);
      expect(r.syncs).toHaveLength(1);
      expect(r.result.cancelled).toBe(true);
    });

    it('starts only the step with the limit again in parallel steps', async () => {
      const r = await runWorkflow({ review: (_i, n) => (n === 1 ? limit() : ok('review')) });
      expect(r.counts.review).toBe(2);
      expect(r.counts.qa).toBe(1);
    });
  });

  describe('infrastructure errors', () => {
    const down = (n: number) => {
      throw ApplicationFailure.nonRetryable(`Runner down ${n}.`, INFRA_FAILURE);
    };
    const shutdown = () => {
      throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
    };
    const skipPauses = () => env.sleep('2 minutes');
    const upToDate: SyncTaskResult = { result: 'up_to_date', note: 'no news', check: null, repos: [], tips: {} };

    it('fails the step after 3 runs with pauses of 10 s and 60 s, and shows the third error', async () => {
      const times: number[] = [];
      let error = '';
      const r = await runWorkflow(
        {
          code: (_i, n) => {
            times.push(Context.current().info.scheduledTimestampMs);
            return down(n);
          },
        },
        async ({ signal, waitState }) => {
          await skipPauses();
          await waitState('failed');
          await signal('cancel');
        },
        { onFailed: (e) => (error = e) },
      );
      expect(r.counts.code).toBe(3);
      expect(error).toContain('Runner down 3.');
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(10_000);
      expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(60_000);
    });

    it('does not count a shutdown of the worker', async () => {
      let error = '';
      const r = await runWorkflow(
        { code: (_i, n) => (n % 2 === 0 ? shutdown() : down(n)) },
        async ({ signal, waitState }) => {
          await skipPauses();
          await waitState('failed');
          await signal('cancel');
        },
        { onFailed: (e) => (error = e) },
      );
      expect(r.counts.code).toBe(5);
      expect(error).toContain('Runner down 5.');
    });

    it('gives 3 attempts again after "Retry"', async () => {
      const r = await runWorkflow({ code: (_i, n) => (n <= 5 ? down(n) : ok('code')) }, async (h) => {
        await skipPauses();
        await h.waitState('failed');
        await h.signal('retry');
        await skipPauses();
        await h.waitState('pr_ready');
      });
      expect(r.counts.code).toBe(6);
      expect(r.states.filter((s) => s === 'failed')).toHaveLength(1);
    });

    it('fails a sync of the task branch after 3 runs', async () => {
      let error = '';
      let n = 0;
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await skipPauses();
          await waitState('failed');
          await signal('cancel');
        },
        { sync: () => down(++n), onFailed: (e) => (error = e) },
      );
      expect(r.syncs).toHaveLength(3);
      expect(error).toContain('Runner down 3.');
    });

    it('fails the baseline check of the gate after 3 runs', async () => {
      let n = 0;
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await skipPauses();
          await waitState('failed');
          await signal('cancel');
        },
        { pipeline: { baselineCheck: true }, gateRun: async () => down(++n) },
      );
      expect(r.baselineCalls).toHaveLength(3);
    });

    it('ends the early check after 3 runs, and the gate runs its own check', async () => {
      let n = 0;
      const r = await runWorkflow(
        {},
        async ({ waitState }) => {
          await skipPauses();
          await waitState('pr_ready');
        },
        { pipeline: { baselineCheck: true }, early: async () => down(++n) },
      );
      expect(r.events.filter((e) => e === 'early')).toHaveLength(3);
      expect(r.baselineCalls).toEqual([false]);
      expect(r.states).not.toContain('failed');
    });

    it('starts only the step with the error again in parallel steps', async () => {
      const r = await runWorkflow({ review: (_i, n) => (n === 1 ? down(n) : ok('review')) }, async (h) => {
        await skipPauses();
        await h.waitState('pr_ready');
      });
      expect(r.counts.review).toBe(2);
      expect(r.counts.qa).toBe(1);
    });

    it('does not count a setup limit, and its extra start keeps the count', async () => {
      const limit = () => {
        throw ApplicationFailure.nonRetryable('The setup did not end.', SETUP_LIMIT_FAILURE);
      };
      const r = await runWorkflow({ code: (_i, n) => (n === 2 ? limit() : down(n)) }, async ({ signal, waitState }) => {
        await skipPauses();
        await waitState('failed');
        await signal('cancel');
      });
      expect(r.counts.code).toBe(4);
    });

    it.each([
      { signalName: 'stop', state: 'stopped' },
      { signalName: 'cancel', state: 'cancelled' },
    ] as const)('"$signalName" during the pause of an agent step starts no new run', async ({ signalName, state }) => {
      const failed = gate();
      let atEnd = 0;
      let runs = 0;
      await runWorkflow(
        {
          code: (_i, n) => {
            runs = n;
            failed.open();
            return down(n);
          },
        },
        async ({ signal, idle, waitState }) => {
          await failed.opened;
          await idle();
          await signal(signalName);
          await waitState(state);
          atEnd = runs;
          if (signalName === 'stop') await signal('cancel');
        },
      );
      expect(atEnd).toBe(1);
      expect(runs).toBe(1);
    });

    it.each([
      { signalName: 'stop', state: 'failed' },
      { signalName: 'cancel', state: 'cancelled' },
    ] as const)('"$signalName" during the pause of a sync starts no new run', async ({ signalName, state }) => {
      const failed = gate();
      let atEnd = 0;
      const r = await runWorkflow(
        {},
        async ({ signal, idle, waitState, syncCount }) => {
          await failed.opened;
          await idle();
          await signal(signalName);
          await waitState(state);
          atEnd = syncCount();
          if (signalName === 'stop') await signal('cancel');
        },
        {
          sync: (n) => {
            if (n > 1) return upToDate;
            failed.open();
            return down(n);
          },
        },
      );
      expect(atEnd).toBe(1);
      expect(r.syncs).toHaveLength(1);
    });
  });

  describe('scripts of a new round', () => {
    const codeFails = (_i: AnyStepInput, n: number): StepResult =>
      n === 1
        ? { step: 'code', outcome: 'succeeded', summary: 'ok', findings: [checkFinding], checkFailed: true }
        : ok('code');

    it('reads the scripts before each code run', async () => {
      const r = await runWorkflow({ code: codeFails });
      expect(r.refreshCalls.map((c) => c.when)).toEqual(['round', 'round']);
      expect(r.counts.code).toBe(2);
      expect(r.refreshCalls[0]!.after).toBe(r.events.indexOf('spec') + 1);
      expect(r.refreshCalls[1]!.after).toBe(r.events.lastIndexOf('code'));
    });

    it.each([
      { scripts: 'changed', changed: true, next: {} },
      { scripts: 'did not change', changed: false, next: { 'test/demo': 't'.repeat(40) } },
    ])('the sync after a round whose scripts $scripts gets the checked tips $next', async ({ changed, next }) => {
      const tips = { 'test/demo': 't'.repeat(40) };
      const r = await runWorkflow({ code: (_i, n) => ok('code', [], n === 1 ? { tips } : {}) }, undefined, {
        pipeline: { check: PROJECT_CHECK },
        roundRefresh: (n) => ({ ok: true, changed: n === 2 && changed }),
        sync: (n) => ({
          result: 'merged',
          note: 'merged',
          check: n === 1 ? { passed: false, findings: [checkFinding] } : null,
          repos: [],
          tips: {},
        }),
      });
      expect(r.syncs.map((x) => x.checkedTips)).toEqual([tips, next]);
    });

    it('a failed read keeps the task running and gives the error to only the next code run', async () => {
      const error = 'The new round cannot read the check and prepare scripts, so it uses the earlier scripts: no';
      const failsTwice = (i: AnyStepInput, n: number) => codeFails(i, n === 2 ? 1 : n);
      const r = await runWorkflow({ code: failsTwice }, undefined, {
        roundRefresh: (n) => (n === 2 ? { ok: false, error } : { ok: true, changed: false }),
      });
      expect(r.states).not.toContain('failed');
      const codes = r.calls.filter((c) => c.step.name === 'code') as { scriptsNote?: string }[];
      expect(codes[0]?.scriptsNote).toBeUndefined();
      expect(codes[1]?.scriptsNote).toBe(error);
      expect(codes).toHaveLength(3);
      expect(codes[2]?.scriptsNote).toBeUndefined();
    });

    it('a throwing read gives the message of the cause to the next code run', async () => {
      const r = await runWorkflow({ code: codeFails }, undefined, {
        roundRefresh: (n) => {
          if (n === 2) throw ApplicationFailure.nonRetryable('disk');
          return { ok: true, changed: false };
        },
      });
      expect(r.states).not.toContain('failed');
      const codes = r.calls.filter((c) => c.step.name === 'code') as { scriptsNote?: string }[];
      expect(codes[1]?.scriptsNote).toContain(
        'The new round cannot read the check and prepare scripts, so it uses the earlier scripts: ',
      );
      expect(codes[1]?.scriptsNote).toContain('disk');
    });

    it('reads the scripts after the answer "continue" to a blocked code step', async () => {
      const r = await runWorkflow(
        { code: (_i, n) => (n === 1 ? { step: 'code', outcome: 'blocked', summary: 'x', findings: [] } : ok('code')) },
        async ({ signal, waitState }) => {
          await waitState('needs_spec_change');
          await signal({ resolve: 'continue', instruction: 'go' });
        },
      );
      expect(r.refreshCalls).toHaveLength(2);
      expect(r.counts.code).toBe(2);
    });

    it('reads the scripts before the code run of a PR review round and before its sync', async () => {
      const r = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('pr_ready');
          await signal({ pr: { kind: 'review', reviewIds: [7] } });
          await waitState('pr_ready', 2);
        },
        { conflictMark: true },
      );
      const round = r.events.indexOf('round');
      const inRound = r.refreshCalls.filter((c) => c.after > round);
      expect(inRound.length).toBeGreaterThanOrEqual(1);
      expect(inRound[0]!.when).toBe('round');
      expect(inRound[0]!.after).toBe(round + 1);
    });
  });

  it('goes spec → code → review and QA → PR with automatic approval', async () => {
    const { result, states, counts, commits, approvals } = await runWorkflow({});
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'reviewing', 'pr_ready']);
    expect(counts).toEqual({ spec: 1, code: 1, review: 1, qa: 1 });
    expect(commits).toEqual([1]);
    expect(approvals).toEqual(['auto']);
    expect(result).toEqual({ draft: false, rounds: 0, openFindings: 0, merged: true, prRounds: 0 });
  });

  it('sends blocking findings back to the code step', async () => {
    const { result, calls, counts } = await runWorkflow({
      review: (_i, n) => ok('review', n === 1 ? [blocking] : []),
    });
    expect(counts.code).toBe(2);
    const secondCode = calls.filter((c) => c.step.name === 'code')[1]!;
    expect(secondCode.round).toBe(1);
    expect(secondCode.findings).toEqual([blocking]);
    expect(result.draft).toBe(false);
  });

  it('waits after a failure and continues after retry', async () => {
    const { states, counts } = await runWorkflow(
      {
        code: (_i, n) =>
          n === 1 ? { step: 'code', outcome: 'failed', summary: 'tests failed', findings: [] } : ok('code'),
      },
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
    );
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'failed', 'coding', 'reviewing', 'pr_ready']);
    expect(counts.code).toBe(2);
  });

  it('"Retry" reads the check and prepare scripts again; an error keeps the task failed until the next "Retry"', async () => {
    const errors: string[] = [];
    const { counts, refreshes } = await runWorkflow(
      {
        code: (_i, n) =>
          n === 1 ? { step: 'code', outcome: 'failed', summary: 'tests failed', findings: [] } : ok('code'),
      },
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
        await waitState('failed', 2);
        await signal('retry');
      },
      { refreshErrors: 1, onFailed: (e) => errors.push(e) },
    );
    expect(refreshes).toBe(2);
    expect(errors).toEqual(['code: tests failed', '"Retry" cannot read the check and prepare scripts: no check.sh']);
    expect(counts.code).toBe(2);
  });

  it('stops a running step and continues after retry', async () => {
    const codeRuns = gate();
    const { states, counts } = await runWorkflow(
      {
        code: async (_i, n) => {
          if (n > 1) return ok('code');
          const ctx = Context.current();
          codeRuns.open();
          for (;;) {
            ctx.heartbeat();
            try {
              await ctx.sleep(50);
            } catch {
              throw new CancelledFailure('stopped');
            }
          }
        },
      },
      async ({ signal, waitState }) => {
        await codeRuns.opened;
        await signal('stop');
        await waitState('stopped');
        await signal('retry');
      },
    );
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'stopped', 'coding', 'reviewing', 'pr_ready']);
    expect(counts.code).toBe(2);
  });

  it('stop during the state save of coding starts no agent step', async () => {
    const { states, counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('coding');
        await signal('stop');
        await waitState('stopped');
        await signal('retry');
      },
      { slowState: 'coding' },
    );
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'stopped', 'coding', 'reviewing', 'pr_ready']);
    expect(counts.code).toBe(1);
  });

  it('stop during the state save of spec_running starts no agent step', async () => {
    const { states, counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_running');
        await signal('stop');
        await waitState('stopped');
        await signal('retry');
      },
      { slowState: 'spec_running' },
    );
    expect(states.slice(0, 4)).toEqual(['queued', 'spec_running', 'stopped', 'spec_running']);
    expect(counts.spec).toBe(1);
  });

  it('a merge during the state save of pr_ready ends the task', async () => {
    const { result } = await runWorkflow({}, undefined, { slowState: 'pr_ready' });
    expect(result).toMatchObject({ merged: true });
  });

  it('a merge during the state save of pr_ready ends the task when the PR has no CI checks', async () => {
    const { result } = await runWorkflow({}, undefined, {
      slowState: 'pr_ready',
      noChecks: true,
      pipeline: { prChecks: 'auto' },
    });
    expect(result).toMatchObject({ merged: true });
  });

  it('cancel during the state save starts no agent step', async () => {
    const { result, states, counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('coding');
        await signal('cancel');
      },
      { slowState: 'coding' },
    );
    expect(result.cancelled).toBe(true);
    expect(counts.code).toBeUndefined();
    expect(states.at(-1)).toBe('cancelled');
  });

  it('shows a pipeline error and reads the pipeline again after retry', async () => {
    const { states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { pipelineErrors: 1 },
    );
    expect(states.slice(0, 3)).toEqual(['queued', 'failed', 'spec_running']);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('shows a PR error and opens the PR again after retry', async () => {
    const { states, counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { prErrors: 1 },
    );
    expect(states.slice(-3)).toEqual(['reviewing', 'failed', 'pr_ready']);
    expect(counts.code).toBe(1);
  });
});

describe('spec review', () => {
  const manual = { pipeline: { specApproval: 'manual' as const } };

  it('starts a revision run after "Request changes"', async () => {
    const { calls, commits } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal('requestChanges');
        await waitState('spec_review', 2);
        await signal({ approve: 2 });
      },
      manual,
    );
    const specs = calls.filter((c) => c.step.role === 'spec');
    expect(specs.map((c) => c.specMode)).toEqual(['new', 'revise']);
    expect(commits).toEqual([2]);
  });

  it('translates each version that waits for a review, and a failure does not fail the task', async () => {
    for (const translateThrows of [false, true]) {
      const { translated, commits } = await runWorkflow(
        {},
        async ({ signal, waitState }) => {
          await waitState('spec_review');
          await signal('requestChanges');
          await waitState('spec_review', 2);
          await signal({ approve: 2 });
        },
        { ...manual, translateThrows },
      );
      expect(translated).toEqual([1, 2]);
      expect(commits).toEqual([2]);
    }
  });

  it('runs the git activities with a heartbeat and with more time than the other activities', async () => {
    const { gitLimits, otherLimits } = await runWorkflow({});
    expect(gitLimits.length).toBeGreaterThanOrEqual(2);
    for (const limit of gitLimits) {
      expect(limit.heartbeatMs).toBeGreaterThan(0);
      expect(limit.startToCloseMs).toBeGreaterThan(Math.max(...otherLimits));
    }
  });

  it('gives the user of a manual approval to commitSpec, and null with no user or with an automatic approval', async () => {
    const user = { providerId: 'kc', sub: 'u1', name: 'Anna Smith' };
    const given = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1, user });
      },
      manual,
    );
    expect(given.users).toEqual([user]);
    const none = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1 });
      },
      manual,
    );
    expect(none.users).toEqual([null]);
    expect((await runWorkflow({})).users).toEqual([null]);
  });

  it('gives the repositories of a manual approval to commitSpec, and none for an automatic approval', async () => {
    const given = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1, repos: ['api'] });
      },
      manual,
    );
    expect(given.repoLists).toEqual([['api']]);
    expect((await runWorkflow({})).repoLists).toEqual([null]);
  });

  it('starts one automatic run for a Mermaid error', async () => {
    const { calls, states } = await runWorkflow(
      { spec: () => ok('spec', [], { mermaidErrors: 1 }) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 2 });
      },
      manual,
    );
    expect(calls.filter((c) => c.step.role === 'spec').map((c) => c.specMode)).toEqual(['new', 'revise']);
    expect(states.filter((s) => s === 'spec_review')).toHaveLength(1);
  });

  it('ends the task after "Cancel" in the review', async () => {
    const { result, states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal('cancel');
      },
      manual,
    );
    expect(result.cancelled).toBe(true);
    expect(states.at(-1)).toBe('cancelled');
  });
});

describe('spec approval with open questions', () => {
  const questions = (timeout = 180) => ({
    pipeline: { specApproval: 'questions' as const, questionTimeoutMinutes: timeout },
  });
  const withQuestions = (n: number | null) => () => ok('spec', [], { openQuestions: n });

  it('approves a spec with no open questions and does not wait for a person', async () => {
    const { states, approvals, accepts } = await runWorkflow({ spec: withQuestions(0) }, undefined, questions());
    expect(states).not.toContain('spec_review');
    expect(approvals).toEqual(['no_questions']);
    expect(accepts).toBe(0);
  });

  it('takes the recommended options after the timeout', async () => {
    const { states, approvals, accepts } = await runWorkflow(
      { spec: withQuestions(2) },
      async ({ waitState }) => {
        await waitState('spec_review');
        await env.sleep('31 minutes');
      },
      questions(30),
    );
    expect(states).toContain('spec_review');
    expect(accepts).toBe(1);
    expect(approvals).toEqual(['timeout']);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('waits for a person after the timeout when the review has open comments', async () => {
    const { approvals, accepts } = await runWorkflow(
      { spec: withQuestions(1) },
      async ({ signal, waitState, accepts }) => {
        await waitState('spec_review');
        await env.sleep('31 minutes');
        for (let i = 0; i < 1200 && accepts() === 0; i++) await new Promise((r) => setTimeout(r, 25));
        await signal({ approve: 1 });
      },
      { ...questions(30), acceptRecommended: false },
    );
    expect(accepts).toBe(1);
    expect(approvals).toEqual(['person']);
  });

  it('shows failed when acceptRecommended fails, and the review again after retry', async () => {
    const { states, notes, approvals } = await runWorkflow(
      { spec: withQuestions(1) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await env.sleep('31 minutes');
        await waitState('failed');
        await signal('retry');
        await waitState('spec_review', 2);
        await signal({ approve: 1 });
      },
      { ...questions(30), acceptRecommended: false, actErrors: { acceptRecommended: 1 } },
    );
    expect(states.filter((s) => s === 'failed')).toHaveLength(1);
    const i = states.indexOf('failed');
    expect(states.slice(i - 1, i + 2)).toEqual(['spec_review', 'failed', 'spec_review']);
    expect(notes.filter((n) => n.includes('open questions'))).toHaveLength(2);
    expect(approvals).toEqual(['person']);
  });

  it('takes the recommended options after retry of acceptRecommended', async () => {
    const { approvals, accepts } = await runWorkflow(
      { spec: withQuestions(1) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await env.sleep('31 minutes');
        await waitState('failed');
        await signal('retry');
      },
      { ...questions(30), actErrors: { acceptRecommended: 1 } },
    );
    expect(accepts).toBe(2);
    expect(approvals).toEqual(['timeout']);
  });

  it('revises the spec after other answers and approves the version with no questions', async () => {
    const { calls, approvals } = await runWorkflow(
      { spec: (_i, call) => ok('spec', [], { openQuestions: call === 1 ? 2 : 0 }) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal('requestChanges');
      },
      questions(),
    );
    expect(calls.filter((c) => c.step.role === 'spec').map((c) => c.specMode)).toEqual(['new', 'revise']);
    expect(approvals).toEqual(['no_questions']);
  });

  it('waits with no timeout when the questions file is not correct', async () => {
    const { accepts, approvals } = await runWorkflow(
      { spec: withQuestions(null) },
      async ({ signal, waitState, idle }) => {
        await waitState('spec_review');
        await env.sleep('31 minutes');
        await idle();
        await signal({ approve: 1 });
      },
      questions(30),
    );
    expect(accepts).toBe(0);
    expect(approvals).toEqual(['person']);
  });

  it('waits with no timeout when the timeout is 0', async () => {
    const { accepts, approvals } = await runWorkflow(
      { spec: withQuestions(1) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1 });
      },
      questions(0),
    );
    expect(accepts).toBe(0);
    expect(approvals).toEqual(['person']);
  });
});

describe('wrong spec during the code step', () => {
  const blocked = (_i: StepInput, n: number): StepResult =>
    n === 1 ? { step: 'code', outcome: 'blocked', summary: 'R2 and R3 conflict', findings: [] } : ok('code');

  it('shows failed when recordDecision fails, and continues after retry', async () => {
    const { states, decisions, calls } = await runWorkflow(
      { code: blocked },
      async ({ signal, waitState }) => {
        await waitState('needs_spec_change');
        await signal({ resolve: 'continue', instruction: 'go' });
        await waitState('failed');
        await signal('retry');
      },
      { actErrors: { recordDecision: 1 } },
    );
    expect(states).toContain('failed');
    expect(decisions).toEqual([{ taskId: 1, action: 'continue', instruction: 'go', specChanges: 0 }]);
    expect(calls.filter((c) => c.step.role === 'code')).toHaveLength(2);
  });

  it('continues with the instruction of a person', async () => {
    const { calls, states, decisions } = await runWorkflow({ code: blocked }, async ({ signal, waitState }) => {
      await waitState('needs_spec_change');
      await signal({ resolve: 'continue', instruction: 'Keep R2. Ignore the position.' });
    });
    expect(states).toContain('needs_spec_change');
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes[1]!.instruction).toBe('Keep R2. Ignore the position.');
    expect(decisions).toEqual([
      { taskId: 1, action: 'continue', instruction: 'Keep R2. Ignore the position.', specChanges: 0 },
    ]);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('changes the spec, waits for the approval, and starts the code step again', async () => {
    const { calls, commits, decisions } = await runWorkflow(
      { code: blocked },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1 });
        await waitState('needs_spec_change');
        await signal({ resolve: 'change_spec' });
        await waitState('spec_review', 2);
        await signal({ approve: 2 });
      },
      { pipeline: { specApproval: 'manual' } },
    );
    expect(calls.filter((c) => c.step.role === 'spec').map((c) => c.specMode)).toEqual(['new', 'problem']);
    expect(commits).toEqual([1, 2]);
    expect(decisions[0]).toMatchObject({ action: 'change_spec', specChanges: 1 });
    expect(calls.filter((c) => c.step.role === 'code').at(-1)!.round).toBe(0);
  });

  it('refuses "Change the spec" at the limit', async () => {
    const { decisions, counts } = await runWorkflow(
      { code: blocked },
      async ({ signal, waitState, idle }) => {
        await waitState('needs_spec_change');
        await signal({ resolve: 'change_spec' });
        await idle();
        await signal({ resolve: 'continue', instruction: 'Do it as you can.' });
      },
      { pipeline: { maxSpecChanges: 0 } },
    );
    expect(decisions).toEqual([{ taskId: 1, action: 'continue', instruction: 'Do it as you can.', specChanges: 0 }]);
    expect(counts.spec).toBe(1);
  });
});

describe('check of the project', () => {
  it('skips review and QA after a failed check and starts a fix round', async () => {
    const { calls, counts } = await runWorkflow({
      code: (_i, n) => (n === 1 ? ok('code', [checkFinding], { checkFailed: true }) : ok('code')),
    });
    expect(counts).toMatchObject({ code: 2, review: 1, qa: 1 });
    const second = calls.filter((c) => c.step.role === 'code')[1]!;
    expect(second.round).toBe(1);
    expect(second.findings).toEqual([checkFinding]);
  });

  it('fails at the round limit and gives one more round after retry', async () => {
    const { states, counts } = await runWorkflow(
      { code: (_i, n) => (n <= 2 ? ok('code', [checkFinding], { checkFailed: true }) : ok('code')) },
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { pipeline: { maxFixRounds: 1 } },
    );
    expect(counts.code).toBe(3);
    expect(states.filter((s) => s === 'failed')).toHaveLength(1);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('gives the check to the code step', async () => {
    const check = { script: 'exit 0', source: 'command', maxSeconds: 60 };
    const { calls } = await runWorkflow({}, undefined, { pipeline: { check } });
    expect(calls.find((c) => c.step.role === 'code')!.check).toEqual(check);
  });
});

describe('taskWorkflow after the PR', () => {
  const review = (...reviewIds: number[]): Signal => ({ pr: { kind: 'review', reviewIds } });

  it('does a PR round after "Request changes" and ends at the merge', async () => {
    const { result, states, calls, prCalls, prRounds } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false },
    );
    expect(states.slice(-6)).toEqual(['pr_ready', 'coding', 'coding', 'reviewing', 'pr_ready', 'merged']);
    expect(prRounds).toEqual([{ prRound: 1, reviewIds: [7] }]);
    expect(calls.filter((c) => c.step.role === 'triage').map((c) => [c.prRound, c.round])).toEqual([[1, 0]]);
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(2);
    expect(codes[1]).toMatchObject({ prRound: 1, prReview: true, round: 0, findings: [] });
    expect(codes[0]!.prReview).toBeUndefined();
    expect(calls.filter((c) => c.step.role === 'spec')).toHaveLength(1);
    expect(calls.filter((c) => c.step.role === 'review').at(-1)!.prRound).toBe(1);
    expect(prCalls.map((c) => c.prRound)).toEqual([0, 1]);
    expect(result).toMatchObject({ merged: true, prRounds: 1 });
  });

  it('writes a new spec version for the route "spec", then changes the code with the review', async () => {
    const { calls, commits, prCalls } = await runWorkflow(
      { triage: () => ok('triage', [], { prRoute: 'spec' }) },
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
      },
    );
    const specs = calls.filter((c) => c.step.role === 'spec');
    expect(specs.map((c) => [c.specMode, c.prRound ?? 0])).toEqual([
      ['new', 0],
      ['pr_feedback', 1],
    ]);
    expect(commits).toEqual([1, 2]);
    const codes = calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
    expect(codes.map((c) => c.prReview ?? false)).toEqual([true]);
    expect(prCalls.map((c) => c.prRound)).toEqual([0, 1]);
  });

  it('waits for the spec approval of a person in the route "spec" with the mode "manual"', async () => {
    const { states } = await runWorkflow(
      { triage: () => ok('triage', [], { prRoute: 'spec' }) },
      async ({ signal, waitState }) => {
        await waitState('spec_review');
        await signal({ approve: 1 });
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('spec_review', 2);
        await signal({ approve: 2 });
        await waitState('pr_ready', 2);
      },
      { pipeline: { specApproval: 'manual' } },
    );
    expect(states.filter((s) => s === 'spec_review')).toHaveLength(2);
  });

  it('only answers the review for the route "reply" and waits for the next review', async () => {
    const { calls, prCalls, answers, states } = await runWorkflow(
      { triage: () => ok('triage', [], { prRoute: 'reply' }) },
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
      },
    );
    expect(answers).toEqual([1]);
    expect(prCalls.map((c) => c.prRound)).toEqual([0]);
    expect(calls.filter((c) => c.step.role === 'code')).toHaveLength(1);
    expect(states.slice(-3)).toEqual(['pr_ready', 'coding', 'pr_ready']);
  });

  it('runs no triage when the reviewer selects "factory: spec"', async () => {
    const { calls } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
      },
      { override: 'spec' },
    );
    expect(calls.filter((c) => c.step.role === 'triage')).toHaveLength(0);
    expect(calls.filter((c) => c.step.role === 'spec').map((c) => c.specMode)).toEqual(['new', 'pr_feedback']);
  });

  it('runs a task with a saved pipeline from before the new settings', async () => {
    const full = defaultPipeline('simulated');
    const noModel = <T extends { model?: unknown }>(step: T): T => ({ ...step, model: undefined });
    const old = {
      ...full,
      specApproval: 'auto' as const,
      spec: noModel(full.spec),
      code: noModel(full.code),
      checks: full.checks.map(noModel),
      triage: undefined,
      plan: undefined,
      epic: undefined,
      maxPrRounds: undefined,
      prClosedDays: undefined,
      questionTimeoutMinutes: undefined,
      prChecks: undefined,
      maxCiRounds: undefined,
      prChecksNoCheckMinutes: undefined,
    } as Pipeline;
    const { calls, counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
      },
      { pipeline: old },
    );
    expect(counts.plan).toBeUndefined();
    expect(counts.spec).toBe(1);
    expect(counts.code).toBeGreaterThanOrEqual(1);
    expect(calls.map((c) => c.step.model)).not.toContain(undefined);
    for (const c of calls.filter((x) => x.step.role !== 'triage')) expect(c.step.model).toBe(LEGACY_PIPELINE.model);
    const triage = calls.filter((c) => c.step.role === 'triage').map((c) => c.step);
    expect(triage).toEqual([LEGACY_PIPELINE.triage(full.code.agent)]);
  });

  it('gives the review only to the first code run of the PR round', async () => {
    const { calls } = await runWorkflow(
      { review: (i) => ok('review', i.prRound === 1 && i.round === 0 ? [blocking] : []) },
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(7));
        await waitState('pr_ready', 2);
      },
    );
    const codes = calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
    expect(codes.map((c) => [c.round, c.prReview ?? false])).toEqual([
      [0, true],
      [1, false],
    ]);
  });

  it('ignores a review that it took before', async () => {
    const { prRounds } = await runWorkflow({}, async ({ signal, waitState }) => {
      await waitState('pr_ready');
      await signal(review(7));
      await waitState('pr_ready', 2);
      await signal(review(7));
      await signal(review(5, 9));
      await waitState('pr_ready', 3);
    });
    expect(prRounds).toEqual([
      { prRound: 1, reviewIds: [7] },
      { prRound: 2, reviewIds: [9] },
    ]);
  });

  it('ignores a review during the work and a reopen of an open PR', async () => {
    const reviewSent = gate();
    const slowCode = async () => {
      await reviewSent.opened;
      return ok('code');
    };
    const { prRounds, states } = await runWorkflow({ code: slowCode }, async ({ signal, waitState, delivered }) => {
      await waitState('coding');
      await signal(review(3));
      await delivered();
      reviewSent.open();
      await waitState('pr_ready');
      await signal({ pr: { kind: 'reopened' } });
    });
    expect(prRounds).toEqual([]);
    expect(states.filter((s) => s === 'coding')).toHaveLength(1);
  });

  it('waits after a close and ends when nobody reopens the PR in time', async () => {
    const { result, states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ pr: { kind: 'closed' } });
        await waitState('pr_closed');
        await env.sleep('3 days');
      },
      { autoMerge: false, pipeline: { prClosedDays: 2 } },
    );
    expect(states.slice(-3)).toEqual(['pr_ready', 'pr_closed', 'pr_closed']);
    expect(result).toMatchObject({ merged: false, prRounds: 0 });
  });

  it('comes back after a reopen and takes a new review', async () => {
    const { prRounds, states } = await runWorkflow({}, async ({ signal, waitState }) => {
      await waitState('pr_ready');
      await signal({ pr: { kind: 'closed' } });
      await waitState('pr_closed');
      await signal(review(4));
      await signal({ pr: { kind: 'reopened' } });
      await waitState('pr_ready', 2);
      await signal(review(4));
      await waitState('pr_ready', 3);
    });
    expect(prRounds).toEqual([{ prRound: 1, reviewIds: [4] }]);
    expect(states).toContain('pr_closed');
  });

  it('fails at the limit of PR rounds and gives one more round after retry', async () => {
    const { prRounds, states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(1));
        await waitState('pr_ready', 2);
        await signal(review(2));
        await waitState('failed');
        await signal('retry');
        await waitState('pr_ready', 3);
      },
      { pipeline: { maxPrRounds: 1 } },
    );
    expect(prRounds.map((r) => r.prRound)).toEqual([1, 2]);
    expect(states.filter((s) => s === 'failed')).toHaveLength(1);
  });

  it('waits for a person when the branch has foreign commits, and overwrites after retry', async () => {
    const { states, prCalls } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { prConflicts: 1 },
    );
    expect(prCalls.map((c) => c.overwrite)).toEqual([false, true]);
    expect(states.slice(-3)).toEqual(['reviewing', 'failed', 'pr_ready']);
  });

  it('ends without a wait when the PR merged during the PR round', async () => {
    const { states, result } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(1));
      },
      { autoMerge: false, prEnded: 'merged' },
    );
    expect(result).toMatchObject({ merged: true, prRounds: 1 });
    expect(states.slice(-3)).toEqual(['coding', 'reviewing', 'merged']);
  });

  it('ends without a wait when the PR merged before the replies of the route "reply"', async () => {
    const { states, result } = await runWorkflow(
      { triage: () => ok('triage', [], { prRoute: 'reply' }) },
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal(review(1));
      },
      { autoMerge: false, prEnded: 'merged' },
    );
    expect(result).toMatchObject({ merged: true, prRounds: 1 });
    expect(states.at(-1)).toBe('merged');
  });
});

describe('PR checks after a push', () => {
  const checks = (result: 'passed' | 'failed' | 'pending' | 'none', ...names: string[]): Signal => ({
    pr: { kind: 'checks', headSha: 'sha', result, names },
  });
  const auto = { prChecks: 'auto' as const, maxCiRounds: 2 };

  it('goes to pr_checks and then to pr_ready with a note when the checks passed', async () => {
    const { states, notes } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('passed'));
        await waitState('pr_ready');
      },
      { pipeline: auto },
    );
    expect(states.slice(-2)).toEqual(['pr_checks', 'pr_ready']);
    expect(notes).toContain('The CI checks passed.');
  });

  it('goes to pr_ready at once when the first read finds no CI checks', async () => {
    const { states, notes } = await runWorkflow({}, undefined, { pipeline: auto, noChecks: true });
    expect(states).not.toContain('pr_checks');
    expect(states.at(-1)).toBe('pr_ready');
    expect(notes.some((n) => n.includes('The PR has no CI checks.'))).toBe(true);
  });

  it('a draft PR of a story does not go to pr_checks', async () => {
    const { states, result } = await runWorkflow(
      { review: () => ok('review', [blocking]) },
      async ({ waitState }) => waitState('pr_ready'),
      { pipeline: { ...auto, maxFixRounds: 0 }, story: true },
    );
    expect(result.draft).toBe(true);
    expect(states).not.toContain('pr_checks');
  });

  it('waits prChecksNoCheckMinutes for the first check before it accepts "none"', async () => {
    const { stateTimes, notes } = await runWorkflow(
      {},
      async ({ signal, waitState, idle }) => {
        await waitState('pr_checks');
        await signal(checks('none'));
        await env.sleep('2 minutes');
        await signal(checks('none'));
        await idle();
        await env.sleep('4 minutes');
        await waitState('pr_ready');
      },
      { pipeline: { ...auto, prChecksNoCheckMinutes: 5 } },
    );
    const at = (state: TaskState) => stateTimes.find((x) => x.state === state)!.atMs;
    expect(at('pr_ready') - at('pr_checks')).toBeGreaterThanOrEqual(5 * 60_000 - 5_000);
    expect(notes).toContain('The PR has no CI checks.');
  });

  it('goes to pr_ready after the timeout and names the pending checks', async () => {
    const { notes } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('pending', 'build', 'lint'));
        await env.sleep('61 minutes');
        await waitState('pr_ready');
      },
      { pipeline: { ...auto, prChecksTimeoutMinutes: 60 } },
    );
    expect(notes.some((n) => n.includes('Pending checks: build, lint'))).toBe(true);
  });

  it('starts a CI round for a failed check with auto, then waits for the checks again', async () => {
    const { states, ciRounds, calls, result, marks } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('failed', 'build'));
        await waitState('pr_checks', 2);
        await signal(checks('passed'));
        await waitState('pr_ready');
      },
      { pipeline: auto },
    );
    expect(ciRounds).toEqual([{ prRound: 1, names: ['build'] }]);
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(2);
    expect(codes[1]).toMatchObject({ prRound: 1, prReview: true, round: 0 });
    expect(calls.filter((c) => c.step.role === 'triage')).toHaveLength(0);
    expect(states.slice(-2)).toEqual(['pr_checks', 'pr_ready']);
    expect(marks).toEqual([]);
    expect(result).toMatchObject({ prRounds: 1 });
  });

  it('gives the mark with button and starts one round after "Fix checks"', async () => {
    const { ciRounds, marks, notes } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('failed', 'build'));
        await waitState('pr_ready');
        await signal('fixChecks');
        await waitState('pr_checks', 2);
        await signal(checks('passed'));
        await waitState('pr_ready', 2);
      },
      { pipeline: { prChecks: 'button' } },
    );
    expect(marks[0]).toEqual(['build']);
    expect(notes.some((n) => n.includes('The CI checks failed: build'))).toBe(true);
    expect(ciRounds).toEqual([{ prRound: 1, names: null }]);
  });

  it('stops at maxCiRounds with the mark, and "Fix checks" gives one more round', async () => {
    const { ciRounds, marks, notes } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('failed', 'build'));
        await waitState('pr_ready');
        await signal('fixChecks');
        await waitState('pr_checks', 2);
        await signal(checks('passed'));
        await waitState('pr_ready', 2);
      },
      { pipeline: { prChecks: 'auto', maxCiRounds: 0 } },
    );
    expect(marks[0]).toEqual(['build']);
    expect(notes.some((n) => n.includes('limit of CI rounds (0)'))).toBe(true);
    expect(ciRounds).toHaveLength(1);
  });

  it('gives pr_ready with the mark when the failure text is empty', async () => {
    const { ciRounds, marks, notes } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('failed', 'build'));
        await waitState('pr_ready');
      },
      { pipeline: auto, ciContext: false },
    );
    expect(ciRounds).toHaveLength(1);
    expect(marks.at(-1)).toEqual(['build']);
    expect(notes.some((n) => n.includes('no CI failure text'))).toBe(true);
  });

  it('CI rounds do not count against maxPrRounds', async () => {
    const { states, result } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal(checks('failed', 'build'));
        await waitState('pr_checks', 2);
        await signal(checks('passed'));
        await waitState('pr_ready');
        await signal({ pr: { kind: 'review', reviewIds: [7] } });
        await waitState('pr_checks', 3);
        await signal(checks('passed'));
        await waitState('pr_ready', 2);
      },
      { pipeline: { ...auto, maxPrRounds: 1 } },
    );
    expect(states.at(-1)).toBe('pr_ready');
    expect(result).toMatchObject({ prRounds: 2 });
  });

  it('a review during pr_checks starts a PR round', async () => {
    const { prRounds } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal({ pr: { kind: 'review', reviewIds: [7] } });
        await waitState('pr_checks', 2);
        await signal(checks('passed'));
        await waitState('pr_ready');
      },
      { pipeline: auto },
    );
    expect(prRounds).toEqual([{ prRound: 1, reviewIds: [7] }]);
  });

  it('a merge during pr_checks ends the task', async () => {
    const { result, states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_checks');
        await signal({ pr: { kind: 'merged' } });
      },
      { pipeline: auto },
    );
    expect(states.at(-1)).toBe('merged');
    expect(result).toMatchObject({ merged: true });
  });
});

describe('sync with the base branch before the push', () => {
  const checkNote = (passed: boolean | null) => {
    if (passed === null) return '';
    return passed ? ' The check passed.' : ' The check failed.';
  };
  const merged = (passed: boolean | null): SyncTaskResult => ({
    result: 'merged',
    note: `Merged main with no conflict.${checkNote(passed)}`,
    check: passed === null ? null : { passed, findings: passed ? [] : [checkFinding] },
    repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'b'.repeat(40), conflictFiles: [] }],
    tips: { 'test/demo': 'm'.repeat(40) },
  });

  it('R11: a clean merge with a passed check pushes after the sync, and the notes tell "merged"', async () => {
    const { events, notes, syncStates, states } = await runWorkflow({}, undefined, { sync: () => merged(true) });
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
    expect(syncStates).toEqual(['coding', 'coding']);
    expect(notes).toContain('Merged main with no conflict. The check passed.');
    expect(notes).toContain('Merged main with no conflict. The check passed. pr');
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('R8: a failed check after the merge gives a fix round, then review, QA, and the sync again', async () => {
    const { events, calls, syncs, counts } = await runWorkflow({}, undefined, {
      sync: (n) => merged(n > 1),
    });
    expect(counts).toMatchObject({ code: 2, review: 2, qa: 2 });
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes[1]).toMatchObject({ round: 1, findings: [checkFinding] });
    expect(syncs.map((x) => x.round)).toEqual([0, 1]);
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
    expect(events.filter((e) => e === 'pr')).toHaveLength(1);
  });

  it('R7: the next sync gets the tip that a fix round checked, and a tip with no new commit pushes', async () => {
    const tip = 't'.repeat(40);
    const { events, syncs, counts, states } = await runWorkflow(
      { code: (i, n) => ok(i.step.name, [], n === 2 ? { tips: { 'test/demo': tip } } : {}) },
      undefined,
      {
        pipeline: { maxFixRounds: 1, check: PROJECT_CHECK },
        sync: (_n, checked) =>
          checked['test/demo'] === tip
            ? {
                result: 'up_to_date',
                note: 'The base branch has no new commits.',
                check: null,
                repos: [],
                tips: checked,
              }
            : merged(false),
      },
    );
    expect(syncs.map((x) => x.checkedTips)).toEqual([{}, { 'test/demo': tip }]);
    expect(counts).toMatchObject({ code: 2 });
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('R3: a code run with a passed check and a sync with no new base give no check-only run', async () => {
    const tip = 't'.repeat(40);
    const { syncs } = await runWorkflow(
      { code: (i) => ok(i.step.name, [], { tips: { 'test/demo': tip } }) },
      undefined,
      { pipeline: { check: PROJECT_CHECK } },
    );
    expect(syncs.map((x) => x.checkedTips)).toEqual([{ 'test/demo': tip }]);
  });

  it('R8: a failed check at the round limit fails the task, and "Retry" gives one more round', async () => {
    const { syncStates, counts, states, syncs } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { pipeline: { maxFixRounds: 1 }, sync: (n) => merged(n > 2) },
    );
    expect(syncStates.filter((s) => s === 'failed')).toHaveLength(1);
    expect(counts.code).toBe(3);
    expect(syncs.map((x) => x.round)).toEqual([0, 1, 2]);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('R7: a clean merge with no check pushes', async () => {
    const { events, counts } = await runWorkflow({}, undefined, { sync: () => merged(null) });
    expect(counts.code).toBe(1);
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
  });

  const conflict: SyncTaskResult = {
    result: 'conflict',
    note: 'conflict with main in a.txt.',
    check: null,
    repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'a'.repeat(40), conflictFiles: ['a.txt'] }],
    tips: {},
  };
  const conflictError = '"Retry" gives one more conflict round.';

  it('a conflict gives a conflict round with the merge instruction, then review, QA, the sync, and the push', async () => {
    const { events, calls, counts, result } = await runWorkflow({}, undefined, {
      sync: (n) => (n === 1 ? conflict : merged(true)),
    });
    expect(counts.code).toBe(2);
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes[1]?.instruction).toContain('conflict with main in a.txt.');
    expect(codes[1]?.mergeBase).toBe(true);
    expect(codes[1]?.instruction).toContain('Keep the behavior of the spec and of the base branch.');
    expect(codes[1]).toMatchObject({ round: 0, findings: [] });
    const after = events.slice(events.lastIndexOf('code'));
    expect([after[0], ...after.slice(1, 3).sort(), ...after.slice(3)]).toEqual(['code', 'qa', 'review', 'sync', 'pr']);
    expect(events.filter((e) => e === 'pr')).toHaveLength(1);
    expect(result.rounds).toBe(0);
  });

  it('the code run after a conflict round has no merge instruction', async () => {
    const { calls } = await runWorkflow({ review: (_i, n) => ok('review', n === 2 ? [blocking] : []) }, undefined, {
      sync: (n) => (n === 1 ? conflict : merged(true)),
    });
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(3);
    expect(codes[2]?.instruction ?? '').not.toContain('Merge the base branch');
    expect(codes[2]?.mergeBase).toBeUndefined();
  });

  it('a conflict round with no new commit skips review and QA and goes to the sync', async () => {
    const { events, calls, counts } = await runWorkflow(
      { code: (_i, n) => (n === 2 ? ok('code', [], { noCommits: true }) : ok('code')) },
      undefined,
      { sync: (n) => (n <= 2 ? conflict : merged(true)) },
    );
    expect(counts.code).toBe(3);
    const codes = calls.filter((c) => c.step.role === 'code');
    expect(codes.map((c) => c.mergeBase ?? false)).toEqual([false, true, true]);
    const second = events.indexOf('code', events.indexOf('code') + 1);
    expect(events.slice(second, second + 3)).toEqual(['code', 'sync', 'code']);
    expect(events.filter((e) => e === 'review')).toHaveLength(2);
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
  });

  it('"no commits" of a usual code run changes nothing', async () => {
    const { events } = await runWorkflow({ code: () => ok('code', [], { noCommits: true }) });
    expect(events.filter((e) => e === 'review')).toHaveLength(1);
    expect(events.at(-1)).toBe('pr');
  });

  it('the error of the limit tells that the last conflict round had no commit', async () => {
    let error = '';
    await runWorkflow(
      { code: (_i, n) => (n === 2 ? ok('code', [], { noCommits: true }) : ok('code')) },
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('cancel');
      },
      { pipeline: { maxConflictRounds: 1 }, sync: () => conflict, autoMerge: false, onFailed: (e) => (error = e) },
    );
    expect(error).toContain('conflict with main in a.txt. The agent made no commit in the last conflict round');
    expect(error).toContain(conflictError);
  });

  it('a conflict at the limit fails the task, and "Retry" gives one more conflict round', async () => {
    const { counts, events, syncStates, states } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('retry');
      },
      { pipeline: { maxConflictRounds: 1 }, sync: (n) => (n <= 2 ? conflict : merged(true)) },
    );
    expect(syncStates.filter((s) => s === 'failed')).toHaveLength(1);
    expect(counts.code).toBe(3);
    expect(events.slice(-2)).toEqual(['sync', 'pr']);
    expect(states.at(-1)).toBe('pr_ready');
  });

  it('the error of the limit tells the rounds, the sync note, and "Retry"', async () => {
    let error = '';
    const { counts } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('failed');
        await signal('cancel');
      },
      { pipeline: { maxConflictRounds: 0 }, sync: () => conflict, autoMerge: false, onFailed: (e) => (error = e) },
    );
    expect(counts.code).toBe(1);
    expect(error).toContain('after 0 conflict rounds');
    expect(error).toContain('conflict with main in a.txt.');
    expect(error).toContain(conflictError);
  });

  it('the count of conflict rounds starts again in a PR round', async () => {
    const { syncStates, counts, syncs } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ pr: { kind: 'review', reviewIds: [7] } });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      {
        autoMerge: false,
        pipeline: { maxConflictRounds: 1 },
        sync: (n) => (n === 1 || n === 3 ? conflict : merged(true)),
      },
    );
    expect(syncStates).not.toContain('failed');
    expect(counts.code).toBe(4);
    expect(syncs.map((x) => x.prRound)).toEqual([0, 0, 1, 1]);
  });

  it('R9: a story runs the sync after its checks and before its merge', async () => {
    const { syncs, result } = await runWorkflow({}, undefined, { story: true, autoMerge: false });
    expect(syncs).toHaveLength(1);
    expect(result.merged).toBe(true);
  });

  it('runs the sync again before the push of a PR round', async () => {
    const { syncs, events } = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ pr: { kind: 'review', reviewIds: [7] } });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false },
    );
    expect(syncs.map((x) => x.prRound)).toEqual([0, 1]);
    expect(events.filter((e) => e === 'sync' || e === 'pr')).toEqual(['sync', 'pr', 'sync', 'pr']);
  });

  it('a draft PR at the round limit has no sync', async () => {
    const { syncs, result } = await runWorkflow({ review: () => ok('review', [blocking]) }, undefined, {
      pipeline: { maxFixRounds: 0 },
    });
    expect(result.draft).toBe(true);
    expect(syncs).toEqual([]);
  });
});

describe('conflict round of a waiting PR', () => {
  const upToDate: SyncTaskResult = {
    result: 'up_to_date',
    note: 'The base branch has no new commits.',
    check: null,
    repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'c'.repeat(40), conflictFiles: [] }],
    tips: {},
  };
  const clean: SyncTaskResult = {
    result: 'merged',
    note: 'Merged main with no conflict. The check passed.',
    check: { passed: true, findings: [] },
    repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'd'.repeat(40), conflictFiles: [] }],
    tips: {},
  };
  const conflict: SyncTaskResult = {
    result: 'conflict',
    note: 'conflict with main in a.txt.',
    check: null,
    repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'e'.repeat(40), conflictFiles: ['a.txt'] }],
    tips: {},
  };
  const round = (results: SyncTaskResult[]) => (n: number) => (n === 1 ? upToDate : (results[n - 2] ?? clean));

  it('R5/R7/R8: button mode ignores the poller; a person starts a clean merge with no code run, then push and comment', async () => {
    const r = await runWorkflow(
      {},
      async ({ signal, waitState, idle, syncCount }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'poller' });
        await idle();
        expect(syncCount()).toBe(1);
        await signal({ conflict: 'person' });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, sync: round([clean]) },
    );
    expect(r.counts).toMatchObject({ spec: 1, code: 1 });
    expect(r.events.slice(r.events.indexOf('pr') + 1)).toEqual(['sync', 'pr', 'finish']);
    expect(r.prCalls.map((c) => c.prRound)).toEqual([0, 0]);
    expect(r.prRounds).toEqual([]);
    expect(r.counts.triage).toBeUndefined();
    expect(r.finishes).toEqual([clean.repos]);
    expect(r.result).toMatchObject({ merged: true, prRounds: 0 });
  });

  it('R5: auto mode starts the round for a poller signal', async () => {
    const r = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'poller' });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, pipeline: { prConflict: 'auto' }, sync: round([clean]) },
    );
    expect(r.syncs).toHaveLength(2);
    expect(r.events.at(-1)).toBe('finish');
  });

  it('R8/R9: a conflict gives a code run with the merge instruction, review, QA, the sync, the push, and the comment', async () => {
    const r = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'person' });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, sync: round([conflict, clean]) },
    );
    const codes = r.calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(2);
    expect(codes[1]?.mergeBase).toBe(true);
    expect(codes[1]).toMatchObject({ round: 0, findings: [] });
    const after = r.events.slice(r.events.lastIndexOf('code'));
    expect([after[0], ...after.slice(1, 3).sort(), ...after.slice(3)]).toEqual([
      'code',
      'qa',
      'review',
      'sync',
      'pr',
      'finish',
    ]);
    expect(r.finishes).toEqual([[{ ...clean.repos[0], conflictFiles: ['a.txt'] }]]);
    expect(r.counts.spec).toBe(1);
  });

  it('R8: a conflict at maxConflictRounds fails the task with the step sync', async () => {
    let error = '';
    const r = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'person' });
        await waitState('failed');
        await signal('cancel');
      },
      {
        autoMerge: false,
        pipeline: { maxConflictRounds: 0 },
        sync: round([conflict]),
        onFailed: (e) => (error = e),
      },
    );
    expect(r.syncStates).toContain('failed');
    expect(error).toContain('"Retry" gives one more conflict round.');
    expect(r.counts.code).toBe(1);
    expect(r.finishes).toEqual([]);
  });

  it('R8: up_to_date gives no push and no comment, and the task waits again', async () => {
    const r = await runWorkflow(
      {},
      async ({ signal, waitState }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'person' });
        await waitState('pr_ready', 2);
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, sync: round([upToDate]) },
    );
    expect(r.events.filter((e) => e === 'pr')).toHaveLength(1);
    expect(r.syncs).toHaveLength(2);
    expect(r.finishes).toEqual([]);
    expect(r.notes.at(-2)).toBe('The base branch has no new commits.');
  });

  it('R4: a signal outside pr_ready is ignored', async () => {
    const r = await runWorkflow(
      {},
      async ({ signal, waitState, idle }) => {
        await signal({ conflict: 'person' });
        await waitState('pr_ready');
        await idle();
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, sync: round([clean]) },
    );
    expect(r.syncs).toHaveLength(1);
  });

  it('R6: a story ignores the signal', async () => {
    const r = await runWorkflow(
      { review: () => ok('review', [blocking]) },
      async ({ signal, waitState, idle }) => {
        await waitState('pr_ready');
        await signal({ conflict: 'person' });
        await idle();
        await signal({ pr: { kind: 'merged' } });
      },
      { autoMerge: false, story: true, pipeline: { maxFixRounds: 0 } },
    );
    expect(r.result.draft).toBe(true);
    expect(r.syncs).toEqual([]);
    expect(r.prCalls).toHaveLength(1);
  });
  describe('PR round with the conflict mark', () => {
    const review = async ({ signal, waitState }: Driver) => {
      await waitState('pr_ready');
      await signal({ pr: { kind: 'review', reviewIds: [7] } });
      await waitState('pr_ready', 2);
    };
    const afterRound = (events: string[]) => events.slice(events.indexOf('round'));

    it('R1/R4/R7: runs the sync before the triage, saves it, and gives the merge instruction to the first code run', async () => {
      const r = await runWorkflow({}, review, { conflictMark: true, sync: round([conflict, clean]) });
      expect(afterRound(r.events).slice(0, 4)).toEqual(['round', 'sync', 'saveSync', 'triage']);
      expect(r.roundSyncs).toEqual([{ prRound: 1, result: 'conflict' }]);
      const codes = r.calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
      expect(codes[0]).toMatchObject({ prReview: true, round: 0 });
      expect(codes[0]?.mergeBase).toBe(true);
      expect(codes[0]?.instruction).toContain(conflict.note);
      expect(r.counts.spec).toBe(1);
      expect(r.finishes).toEqual([]);
      expect(r.prCalls.map((c) => c.prRound)).toEqual([0, 1]);
    });

    it('R7: the route "spec" after a conflict gives the merge instruction to the code run after the spec', async () => {
      const r = await runWorkflow({ triage: () => ok('triage', [], { prRoute: 'spec' }) }, review, {
        conflictMark: true,
        sync: round([conflict, clean]),
      });
      const codes = r.calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
      expect(codes[0]?.mergeBase).toBe(true);
      expect(r.counts.spec).toBe(2);
    });

    it('R8: the route "reply" after a clean merge pushes with the PR round and posts no conflict comment', async () => {
      const r = await runWorkflow({ triage: () => ok('triage', [], { prRoute: 'reply' }) }, review, {
        conflictMark: true,
        sync: round([clean, clean]),
      });
      expect(afterRound(r.events)).toEqual(['round', 'sync', 'saveSync', 'triage', 'sync', 'pr']);
      expect(r.answers).toEqual([]);
      expect(r.finishes).toEqual([]);
      expect(r.prCalls.map((c) => c.prRound)).toEqual([0, 1]);
      expect(r.counts.code).toBe(1);
      expect(r.result).toMatchObject({ prRounds: 1 });
    });

    it('R8: a failed check of the merge in the route "reply" gives a fix round before the push', async () => {
      const failed: SyncTaskResult = {
        ...clean,
        note: 'Merged main with no conflict. The check failed.',
        check: { passed: false, findings: [checkFinding] },
      };
      const r = await runWorkflow({ triage: () => ok('triage', [], { prRoute: 'reply' }) }, review, {
        conflictMark: true,
        sync: round([failed, clean]),
      });
      const codes = r.calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
      expect(codes.map((c) => [c.round, c.findings])).toEqual([[1, [checkFinding]]]);
      expect(r.syncs).toHaveLength(3);
      expect(r.answers).toEqual([]);
      expect(r.prCalls.map((c) => c.prRound)).toEqual([0, 1]);
    });

    it('R9: the route "reply" after "no new commits" only answers', async () => {
      const r = await runWorkflow({ triage: () => ok('triage', [], { prRoute: 'reply' }) }, review, {
        conflictMark: true,
        sync: round([upToDate]),
      });
      expect(r.roundSyncs).toEqual([{ prRound: 1, result: 'up_to_date' }]);
      expect(r.answers).toEqual([1]);
      expect(r.prCalls.map((c) => c.prRound)).toEqual([0]);
    });

    it('R2: no conflict mark gives no sync before the triage', async () => {
      const r = await runWorkflow({}, review, { sync: round([clean]) });
      expect(afterRound(r.events).slice(0, 2)).toEqual(['round', 'triage']);
      expect(r.roundSyncs).toEqual([]);
      const codes = r.calls.filter((c) => c.step.role === 'code' && c.prRound === 1);
      expect(codes[0]?.instruction ?? null).toBeNull();
    });
  });
});
