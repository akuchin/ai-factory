import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EpicActionMessage as EpicAction } from '../src/domain/signal-messages';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { ApplicationFailure } from '@temporalio/common';
import { Worker } from '@temporalio/worker';
import { installTestRuntime } from './helpers/temporal-runtime';
import { workflowBundle } from './helpers/workflow-bundle';
import { workflowIdle } from './helpers/workflow-idle';
import type { EpicPlan, Pipeline, TaskState } from '@ai-factory/shared';
import type { StepResult } from '../src/temporal/activities';
import type { AnyStepInput } from './helpers/step-types';
import {
  approveSpecSignal,
  cancelSignal,
  epicActionSignal,
  prEventSignal,
  resolveConflictSignal,
  retrySignal,
} from '../src/temporal/signals';
import { INFRA_FAILURE, SETUP_LIMIT_FAILURE } from '../src/temporal/failures';
import { epicWorkflow, taskWorkflow } from '../src/temporal/workflows';
import { DEFAULT_EPIC, defaultPipeline } from './helpers/defaults';

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  installTestRuntime();
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await env?.teardown();
});

const EPIC_ID = 1;

const story = (key: string, dependsOn: string[] = [], areas: string[] = [key]) => ({
  key,
  title: key,
  body: '',
  acceptance: [],
  dependsOn,
  areas,
});

interface Opts {
  plan?: EpicPlan;
  replan?: EpicPlan;
  pipeline?: Partial<Pipeline>;
  mergeConflicts?: Record<string, number>;
  emptyConflictRounds?: boolean;
  cancelStory?: string;
  asTask?: boolean;
  syncConflicts?: number;
  syncConflictCalls?: number[];
  movedMerges?: Record<string, number>;
  storySyncConflicts?: number;
  syncCheckFailCalls?: number[];
  syncSetupLimitCalls?: number[];
  syncDown?: boolean;
  actErrors?: Partial<Record<'skipStory' | 'cleanupEpic' | 'makeEpic', number>>;
  planQuestions?: number | null;
  noApproval?: boolean;
}

async function runEpic(opts: Opts, drive?: (h: Driver) => Promise<void>) {
  const taskQueue = `epic-${Math.random().toString(36).slice(2)}`;
  const states: { taskId: number; state: TaskState; step: string | null }[] = [];
  const errors: { taskId: number; error: string }[] = [];
  const events: string[] = [];
  const calls: AnyStepInput[] = [];
  const merges: number[] = [];
  const mergeKinds: string[] = [];
  const prsOpened: number[] = [];
  const cleanups: number[] = [];
  const madeEpic: number[] = [];
  const earlyChecks: number[] = [];
  const syncs: number[] = [];
  const epicPrs: number[] = [];
  const fixes: number[] = [];
  const ciRounds: number[] = [];
  const ciFixes: number[] = [];
  const fixConflicts: (string | null | undefined)[] = [];
  const skips: number[] = [];
  const startBy: (string | undefined)[] = [];
  let accepts = 0;
  const actErrors = { ...opts.actErrors };
  const failAct = (name: 'skipStory' | 'cleanupEpic' | 'makeEpic') => {
    const left = actErrors[name] ?? 0;
    if (left <= 0) return;
    actErrors[name] = left - 1;
    throw ApplicationFailure.nonRetryable('The database is not available');
  };
  const pipeline: Pipeline = {
    ...defaultPipeline('simulated'),
    specApproval: 'manual',
    baselineCheck: false,
    prChecks: 'off',
    ...opts.pipeline,
  };
  let planVersion = 0;
  const specVersions: Record<number, number> = {};
  const mergeConflicts = { ...opts.mergeConflicts };
  const movedMerges = { ...opts.movedMerges };
  const storySyncs: number[] = [];
  let storySyncConflicts = opts.storySyncConflicts ?? 0;
  let syncConflicts = opts.syncConflicts ?? 0;
  const plans: Record<number, EpicPlan> = {};
  const keyOf = new Map<number, string>();
  const ids = new Map<string, number>();
  const refFor = (key: string) => {
    let id = ids.get(key);
    if (id === undefined) {
      id = 100 + ids.size;
      ids.set(key, id);
      keyOf.set(id, key);
    }
    return { key, taskId: id, workflowId: `wf-${taskQueue}/${key}` };
  };

  const merge = (i: { taskId: number }) => {
    const key = keyOf.get(i.taskId) ?? '';
    if ((movedMerges[key] ?? 0) > 0) {
      movedMerges[key] = (movedMerges[key] ?? 0) - 1;
      return { merged: false as const, moved: true as const };
    }
    if ((mergeConflicts[key] ?? 0) > 0) {
      mergeConflicts[key] = (mergeConflicts[key] ?? 0) - 1;
      return { merged: false as const, conflict: 'conflict' };
    }
    merges.push(i.taskId);
    events.push(`merge:${key}`);
    return { merged: true as const, note: 'merged' };
  };

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle: await workflowBundle(),
    activities: {
      async runBaselineCheck(i: { taskId: number; early?: boolean }) {
        if (i.early) earlyChecks.push(i.taskId);
        return { result: 'passed' };
      },
      async recordState(s: { taskId: number; state: TaskState; step: string | null; error?: string }) {
        if (s.error) errors.push({ taskId: s.taskId, error: s.error });
        states.push({ taskId: s.taskId, state: s.state, step: s.step });
      },
      async loadPipeline() {
        return { ok: true, pipeline };
      },
      async refreshScripts() {
        return { ok: true, changed: false };
      },
      async runAgentStep(input: AnyStepInput): Promise<StepResult> {
        calls.push(input);
        events.push(`${input.step.role}:${keyOf.get(input.taskId) ?? 'epic'}`);
        const ok: StepResult = { step: input.step.name, outcome: 'succeeded', summary: 'ok', findings: [] };
        if (input.step.role === 'plan') {
          planVersion++;
          plans[planVersion] = planVersion > 1 && opts.replan ? opts.replan : (opts.plan ?? { stories: [] });
          const stories = plans[planVersion]?.stories.length ?? 0;
          if (input.specMode === 'split' && stories <= 1) {
            planVersion--;
            return { ...ok, planStories: stories };
          }
          return {
            ...ok,
            specVersion: planVersion,
            mermaidErrors: 0,
            openQuestions: opts.planQuestions ?? null,
            planStories: stories,
          };
        }
        if (input.step.role === 'spec') {
          specVersions[input.taskId] = (specVersions[input.taskId] ?? 0) + 1;
          return { ...ok, specVersion: specVersions[input.taskId], mermaidErrors: 0 };
        }
        if (input.step.role === 'code' && opts.cancelStory && keyOf.get(input.taskId) === opts.cancelStory) {
          return { ...ok, outcome: 'failed', error: 'boom' };
        }
        if (opts.emptyConflictRounds && input.mergeBase) return { ...ok, noCommits: true };
        return ok;
      },
      async commitSpec() {
        return { path: 'p', sha: 's' };
      },
      async translateSpec() {
        return { ok: true };
      },
      async startEpic(i: { version: number; by?: string }) {
        startBy.push(i.by);
        const plan = plans[i.version] ?? { stories: [] };
        return { plan, stories: plan.stories.map((s) => refFor(s.key)) };
      },
      async syncEpic() {
        syncs.push(Date.now());
        if (opts.syncDown) throw ApplicationFailure.nonRetryable(`Runner down ${syncs.length}.`, INFRA_FAILURE);
        if (opts.syncSetupLimitCalls?.includes(syncs.length)) {
          throw ApplicationFailure.nonRetryable('The setup of the workspace did not end.', SETUP_LIMIT_FAILURE);
        }
        if (opts.syncConflictCalls?.includes(syncs.length) || syncConflicts > 0) {
          if (syncConflicts > 0) syncConflicts--;
          return {
            result: 'conflict',
            note: 'main has a conflict',
            repos: [],
            findings: [],
          };
        }
        if (opts.syncCheckFailCalls?.includes(syncs.length)) {
          const findings = [
            {
              source: 'check',
              severity: 'blocking',
              title: 'Tests fail',
              detail: 'x',
            },
          ];
          return {
            result: 'check_failed',
            note: 'merged',
            repos: [],
            findings,
          };
        }
        return { result: 'merged', note: 'merged', repos: [], findings: [] };
      },
      async syncTaskBranch(i: { taskId: number }) {
        storySyncs.push(i.taskId);
        if (storySyncConflicts > 0) {
          storySyncConflicts--;
          return {
            result: 'conflict',
            note: 'conflict in a.ts',
            check: null,
            repos: [],
            tips: {},
          };
        }
        return {
          result: 'up_to_date',
          note: 'The base branch has no new commits.',
          check: null,
          repos: [],
          tips: {},
        };
      },
      async openPullRequest(i: { taskId: number }) {
        prsOpened.push(i.taskId);
        return { note: 'pr' };
      },
      async mergeStoryBranch(i: { taskId: number }) {
        mergeKinds.push('branch');
        return merge(i);
      },
      async mergeStory(i: { taskId: number }) {
        mergeKinds.push('pr');
        return merge(i);
      },
      async cleanupEpic(i: { taskId: number }) {
        failAct('cleanupEpic');
        cleanups.push(i.taskId);
      },
      async makeEpic(i: { taskId: number }) {
        failAct('makeEpic');
        madeEpic.push(i.taskId);
      },
      async openEpicPr(i: { prRound: number }) {
        epicPrs.push(i.prRound);
        return { note: 'final PR' };
      },
      async startPrRound() {
        return { reviewers: ['alice'], comments: 1, override: null };
      },
      async startCiRound(i: { prRound: number }) {
        ciRounds.push(i.prRound);
        return { started: true, names: ['build'] };
      },
      async hasNoPrChecks() {
        return false;
      },
      async setPrChecksMark() {},
      async createFixStory(i: { prRound: number; conflict?: string | null; ci?: boolean }) {
        fixes.push(i.prRound);
        if (i.ci) ciFixes.push(i.prRound);
        fixConflicts.push(i.conflict);
        return refFor(`fix-${i.prRound}`);
      },
      async createSyncStory(i: { n: number }) {
        return refFor(`sync-${i.n}`);
      },
      async skipStory(i: { taskId: number }) {
        failAct('skipStory');
        skips.push(i.taskId);
      },
      async recordDecision() {},
      async acceptRecommended() {
        accepts++;
        return { accepted: true };
      },
      async answerPrRound() {
        return { note: 'replies' };
      },
    },
  });

  const workflowId = `wf-${taskQueue}`;
  const epicStates = () => states.filter((s) => s.taskId === EPIC_ID);
  const result = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(opts.asTask ? taskWorkflow : epicWorkflow, {
      taskQueue,
      workflowId,
      args: [{ taskId: EPIC_ID }],
    });
    const waitFor = async (what: string, fn: () => boolean) => {
      for (let i = 0; i < 600 && !fn(); i++) await new Promise((r) => setTimeout(r, 25));
      if (!fn())
        throw new Error(
          `${what} did not come. Epic states: ${epicStates()
            .map((x) => x.state)
            .join(', ')}`,
        );
    };
    const driver: Driver = {
      epic: (a) => handle.signal(epicActionSignal, a),
      approve: (version) => handle.signal(approveSpecSignal, { version }),
      idle: () => workflowIdle(handle),
      cancel: () => handle.signal(cancelSignal),
      retry: () => handle.signal(retrySignal),
      merged: () => handle.signal(prEventSignal, { kind: 'merged' }),
      conflict: () => handle.signal(resolveConflictSignal, { source: 'person' }),
      review: (id) => handle.signal(prEventSignal, { kind: 'review', reviewIds: [id] }),
      checks: (result, ...names) => handle.signal(prEventSignal, { kind: 'checks', headSha: 'sha', result, names }),
      cancelStory: async (key) => {
        await env.client.workflow.getHandle(`wf-${taskQueue}/${key}`).signal(cancelSignal);
      },
      waitEpic: (s, n = 1) => waitFor(`Epic state ${s}`, () => epicStates().filter((x) => x.state === s).length >= n),
      waitStory: (key, s) =>
        waitFor(`State ${s} of ${key}`, () => states.some((x) => x.taskId === ids.get(key) && x.state === s)),
    };
    if (opts.noApproval) {
    } else if (!opts.asTask || ((opts.plan?.stories.length ?? 0) > 1 && !opts.actErrors?.makeEpic)) {
      await driver.waitEpic('spec_review');
      await driver.approve(1);
    }
    if (drive) await drive(driver);
    return handle.result();
  });
  const order = merges.map((id) => keyOf.get(id));
  return {
    result,
    order,
    states,
    events,
    epicErrors: errors.filter((x) => x.taskId === EPIC_ID).map((x) => x.error),
    epicStates: epicStates().map((s) => s.state),
    calls,
    syncs,
    storySyncs,
    epicPrs,
    fixes,
    ciRounds,
    ciFixes,
    fixConflicts,
    skips,
    startBy,
    accepts: () => accepts,
    ids,
    mergeKinds,
    prsOpened,
    cleanups,
    madeEpic,
    earlyChecks,
    stateSteps: () => epicStates().map((x) => `${x.state}:${x.step}`),
  };
}

interface Driver {
  epic: (a: EpicAction) => Promise<void>;
  approve: (version: number) => Promise<void>;
  idle: () => Promise<void>;
  cancel: () => Promise<void>;
  retry: () => Promise<void>;
  merged: () => Promise<void>;
  review: (id: number) => Promise<void>;
  checks: (result: 'passed' | 'failed' | 'pending' | 'none', ...names: string[]) => Promise<void>;
  conflict: () => Promise<void>;
  cancelStory: (key: string) => Promise<void>;
  waitEpic: (s: TaskState, n?: number) => Promise<void>;
  waitStory: (key: string, s: TaskState) => Promise<void>;
}

describe('epic workflow', () => {
  it('E1: runs the stories in the order of the dependencies and opens the final PR', async () => {
    const plan = {
      stories: [story('schema'), story('api', ['schema']), story('cli', ['schema']), story('docs', ['api', 'cli'])],
    };
    const r = await runEpic({ plan }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.result).toEqual({ merged: true, stories: 4 });
    expect(r.order[0]).toBe('schema');
    expect(r.order.at(-1)).toBe('docs');
    expect(new Set(r.order.slice(1, 3))).toEqual(new Set(['api', 'cli']));
    expect(r.syncs.length).toBe(3);
    expect(r.epicPrs).toEqual([0]);
    const planRun = r.calls.find((c) => c.step.role === 'plan');
    expect(planRun?.specMode).toBe('new');
    expect(r.states.filter((s) => s.taskId !== EPIC_ID && s.state === 'spec_review')).toEqual([]);
  }, 60_000);

  it('E2: does not run two stories with a common area at the same time', async () => {
    const plan = {
      stories: [story('a', [], ['src/db']), story('b', [], ['src/db/store.ts']), story('c', [], ['src/cli'])],
    };
    const r = await runEpic({ plan, pipeline: { epic: { ...DEFAULT_EPIC, maxParallelStories: 3 } } }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.events.filter((e) => e === 'code:b')).toHaveLength(1);
    expect(r.events.indexOf('code:b')).toBeGreaterThan(r.events.indexOf('merge:a'));
    expect(r.order).toContain('c');
  }, 60_000);

  it('E3: a merge conflict of a story PR starts a code run with the conflict instruction', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, mergeConflicts: { a: 1 } }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    const codes = r.calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(2);
    expect(codes[1]?.instruction).toContain('cannot merge into the base branch');
    expect(codes[1]?.mergeBase).toBe(true);
    expect(codes[1]?.instruction).toContain('Keep the behavior of the spec and of the merged stories.');
    expect(r.order).toEqual(['a']);
  }, 60_000);

  it('E3: a conflict round of a story with no new commit skips review and QA and tries the merge again', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, mergeConflicts: { a: 2 }, emptyConflictRounds: true }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    const id = r.ids.get('a');
    const of = (role: string) => r.calls.filter((c) => c.taskId === id && c.step.role === role);
    expect(of('code')).toHaveLength(3);
    expect(of('review')).toHaveLength(1);
    expect(of('qa')).toHaveLength(1);
    expect(r.order).toEqual(['a']);
  }, 60_000);

  it('E3b: a sync conflict of a story counts against epic.maxConflictRounds', async () => {
    const plan = { stories: [story('a')] };
    const epic = { ...DEFAULT_EPIC, maxConflictRounds: 1 };
    const r = await runEpic({ plan, storySyncConflicts: 2, pipeline: { epic } }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancelStory('a');
      await h.waitEpic('epic_blocked');
      await h.cancel();
    });
    const codes = r.calls.filter((c) => c.step.role === 'code');
    expect(codes).toHaveLength(2);
    expect(codes[1]?.mergeBase).toBe(true);
    expect(r.storySyncs).toHaveLength(2);
    expect(r.order).toEqual([]);
  }, 60_000);

  it('counts the sync conflicts and the merge conflicts of a story in one number', async () => {
    const plan = { stories: [story('a')] };
    const epic = { ...DEFAULT_EPIC, maxConflictRounds: 1 };
    const opts = { plan, storySyncConflicts: 1, mergeConflicts: { a: 1 }, pipeline: { epic } };
    const r = await runEpic(opts, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancelStory('a');
      await h.waitEpic('epic_blocked');
      await h.cancel();
    });
    const failed = r.states.filter((s) => s.taskId === r.ids.get('a') && s.state === 'failed');
    expect(failed.map((s) => s.step)).toEqual(['merge']);
    expect(r.order).toEqual([]);
  }, 60_000);

  it('starts an epic sync again one time after a setup limit', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncSetupLimitCalls: [1] }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.syncs).toHaveLength(2);
    expect(r.epicErrors).toEqual([]);
  }, 60_000);

  it('fails an epic sync after 3 infrastructure errors', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncDown: true }, async (h) => {
      await env.sleep('2 minutes');
      await h.waitEpic('failed');
      await h.cancel();
    });
    expect(r.syncs).toHaveLength(3);
    expect(r.epicErrors).toEqual([expect.stringContaining('Runner down 3.')]);
  }, 60_000);

  it('E3c: a moved epic branch makes the story sync again with no conflict round', async () => {
    const plan = { stories: [story('a')] };
    const epic = { ...DEFAULT_EPIC, maxConflictRounds: 0 };
    const r = await runEpic({ plan, movedMerges: { a: 2 }, pipeline: { epic } }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    const a = r.ids.get('a');
    expect(r.storySyncs).toEqual([a, a, a]);
    expect(r.calls.filter((c) => c.step.role === 'code')).toHaveLength(1);
    expect(r.order).toEqual(['a']);
  }, 60_000);

  it('E4a: a conflict signal of the final PR runs the epic sync, and the PR waits again', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.conflict();
      await h.waitEpic('pr_ready', 2);
      await h.merged();
    });
    expect(r.syncs).toHaveLength(2);
    expect(r.epicPrs).toEqual([0, 0]);
    expect(r.result.merged).toBe(true);
  }, 60_000);

  it('E4b: a conflict of the epic sync of the final PR blocks the epic, and "retry_sync" syncs again', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncConflictCalls: [2] }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.conflict();
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'retry_sync' });
      await h.waitEpic('pr_ready', 2);
      await h.merged();
    });
    expect(r.syncs).toHaveLength(3);
    expect(r.result.merged).toBe(true);
  }, 60_000);

  it('E4c: a failed check of the epic sync blocks the final PR, and "resolve_sync" runs a sync story', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncCheckFailCalls: [2] }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.conflict();
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'resolve_sync' });
      await h.waitEpic('pr_ready', 2);
      await h.merged();
    });
    expect(r.epicErrors).toEqual([expect.stringContaining('Tests fail')]);
    expect(r.order).toEqual(['a', 'sync-1']);
    expect(r.epicPrs).toEqual([0, 0]);
  }, 60_000);

  it('E4: a cancelled story blocks the epic until "skip", and the dependent story starts', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const r = await runEpic({ plan, cancelStory: 'a' }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancelStory('a');
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'skip', key: 'a' });
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.order).toEqual(['b']);
    expect(r.skips).toEqual([r.ids.get('a')]);
    expect(r.result.merged).toBe(true);
  }, 60_000);

  it('E4f: a failed skipStory shows failed with the step epic, and "retry" skips the story', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const r = await runEpic({ plan, cancelStory: 'a', actErrors: { skipStory: 1 } }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancelStory('a');
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'skip', key: 'a' });
      await h.waitEpic('failed');
      await h.retry();
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.stateSteps()).toContain('failed:epic');
    expect(r.skips).toEqual([r.ids.get('a')]);
    expect(r.order).toEqual(['b']);
    expect(r.result.merged).toBe(true);
  }, 60_000);

  it('E4g: a failed cleanupEpic shows failed with the step pr, and "retry" shows merged again', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, actErrors: { cleanupEpic: 1 } }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
      await h.waitEpic('failed');
      await h.retry();
    });
    const steps = r.stateSteps();
    expect(steps).toContain('failed:pr');
    expect(steps.at(-1)).toBe('merged:null');
    expect(r.cleanups).toEqual([EPIC_ID]);
    expect(r.result).toEqual({ merged: true, stories: 1 });
  }, 60_000);

  it('E12a: a failed makeEpic shows failed with the step plan, and "retry" starts the epic', async () => {
    const r = await runEpic(
      {
        asTask: true,
        plan: { stories: [story('a'), story('b', ['a'])] },
        pipeline: { epic: { ...DEFAULT_EPIC, autoSplit: true } },
        actErrors: { makeEpic: 1 },
      },
      async (h) => {
        await h.waitEpic('failed');
        await h.retry();
        await h.waitEpic('spec_review');
        await h.approve(1);
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.stateSteps()).toContain('failed:plan');
    expect(r.madeEpic).toEqual([EPIC_ID]);
    expect(r.result).toMatchObject({ merged: true });
  }, 60_000);

  it('E5: a sync conflict blocks the epic. "retry_sync" syncs again', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const r = await runEpic({ plan, syncConflicts: 1 }, async (h) => {
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'retry_sync' });
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.syncs.length).toBe(3);
    expect(r.order).toEqual(['a', 'b']);
  }, 60_000);

  it('E6: "Request changes" on the final PR runs a fix story, then the PR is published again', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.review(7);
      await h.waitEpic('pr_ready', 2);
      await h.merged();
    });
    expect(r.fixes).toEqual([1]);
    expect(r.fixConflicts).toEqual([null]);
    expect(r.order).toEqual(['a', 'fix-1']);
    expect(r.epicPrs).toEqual([0, 1]);
  }, 60_000);

  it('E6b: a failed check of the final PR runs a fix story with the CI text and counts against maxCiRounds', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, pipeline: { prChecks: 'auto', maxCiRounds: 1 } }, async (h) => {
      await h.waitEpic('pr_checks');
      await h.checks('failed', 'build');
      await h.waitEpic('pr_checks', 2);
      await h.checks('failed', 'build');
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.ciRounds).toEqual([1]);
    expect(r.ciFixes).toEqual([1]);
    expect(r.order).toEqual(['a', 'fix-1']);
  }, 60_000);

  it('E6a: a sync conflict before the final PR blocks the epic, and the PR opens after "retry_sync"', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncConflicts: 1 }, async (h) => {
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'retry_sync' });
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.syncs.length).toBe(2);
    expect(r.epicPrs).toEqual([0]);
    expect(r.result.merged).toBe(true);
  }, 60_000);

  it('a PR round syncs the epic branch, and a sync conflict goes to the fix story', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, syncConflictCalls: [2] }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.review(7);
      await h.waitEpic('pr_ready', 2);
      await h.merged();
    });
    expect(r.syncs.length).toBe(2);
    expect(r.fixConflicts).toEqual([
      'The sync of the epic branch with the default branch has a conflict: main has a conflict',
    ]);
    expect(r.order).toEqual(['a', 'fix-1']);
  }, 60_000);

  it('E7: "replan" writes a new plan version, and the new story runs after approval', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const replan = { stories: [story('a'), story('c', ['a'])] };
    const r = await runEpic({ plan, replan, cancelStory: 'a' }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancelStory('a');
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'replan', instruction: 'Do c, not b.' });
      await h.waitEpic('spec_review', 2);
      await h.approve(2);
      await h.waitEpic('epic_blocked', 2);
      await h.epic({ action: 'skip', key: 'a' });
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    const replanRun = r.calls.filter((c) => c.step.role === 'plan')[1];
    expect(replanRun?.specMode).toBe('replan');
    expect(replanRun?.instruction).toBe('Do c, not b.');
    expect(r.order).toEqual(['c']);
  }, 60_000);

  it('E13: with planApproval auto the stories start with no signal', async () => {
    const r = await runEpic(
      {
        plan: { stories: [story('a')] },
        noApproval: true,
        pipeline: { epic: { ...DEFAULT_EPIC, planApproval: 'auto' } },
      },
      async (h) => {
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.epicStates).not.toContain('spec_review');
    expect(r.startBy).toEqual(['auto']);
    expect(r.order).toEqual(['a']);
  }, 60_000);

  it('E13a: with planApproval questions and no open questions the stories start with no signal', async () => {
    const r = await runEpic(
      {
        plan: { stories: [story('a')] },
        noApproval: true,
        planQuestions: 0,
        pipeline: { epic: { ...DEFAULT_EPIC, planApproval: 'questions' } },
      },
      async (h) => {
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.epicStates).not.toContain('spec_review');
    expect(r.startBy).toEqual(['no_questions']);
  }, 60_000);

  it('E13b: with planApproval questions and open questions the plan waits, then the timeout approves', async () => {
    const r = await runEpic(
      {
        plan: { stories: [story('a')] },
        noApproval: true,
        planQuestions: 2,
        pipeline: { epic: { ...DEFAULT_EPIC, planApproval: 'questions' }, questionTimeoutMinutes: 30 },
      },
      async (h) => {
        await h.waitEpic('spec_review');
        await env.sleep('31 minutes');
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.accepts()).toBe(1);
    expect(r.startBy).toEqual(['timeout']);
  }, 60_000);

  it('E13c: with planApproval questions and a missing questions file the plan waits for a person', async () => {
    const r = await runEpic(
      {
        plan: { stories: [story('a')] },
        noApproval: true,
        planQuestions: null,
        pipeline: { epic: { ...DEFAULT_EPIC, planApproval: 'questions' }, questionTimeoutMinutes: 30 },
      },
      async (h) => {
        await h.waitEpic('spec_review');
        await env.sleep('31 minutes');
        await h.idle();
        await h.approve(1);
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.accepts()).toBe(0);
    expect(r.startBy).toEqual(['person']);
  }, 60_000);

  it('E13d: a replan with planApproval auto starts the new stories with no signal', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const replan = { stories: [story('a'), story('c', ['a'])] };
    const r = await runEpic(
      {
        plan,
        replan,
        cancelStory: 'a',
        noApproval: true,
        pipeline: { epic: { ...DEFAULT_EPIC, planApproval: 'auto' } },
      },
      async (h) => {
        await h.waitStory('a', 'failed');
        await h.cancelStory('a');
        await h.waitEpic('epic_blocked');
        await h.epic({ action: 'replan', instruction: 'Do c, not b.' });
        await h.waitEpic('epic_blocked', 2);
        await h.epic({ action: 'skip', key: 'a' });
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.epicStates).not.toContain('spec_review');
    expect(r.startBy).toEqual(['auto', 'auto']);
    expect(r.order).toEqual(['c']);
  }, 60_000);

  it('E8: "cancel" of the epic cancels the running stories', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, cancelStory: 'a' }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancel();
    });
    expect(r.result).toEqual({ merged: false, cancelled: true, stories: 1 });
    expect(r.states.some((s) => s.taskId === r.ids.get('a') && s.state === 'cancelled')).toBe(true);
  }, 60_000);

  it('E9: with storyPr "on_problem" a story gets no PR, and the factory merges its branch', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.mergeKinds).toEqual(['branch']);
    expect(r.prsOpened).toEqual([]);
    expect(r.cleanups).toEqual([EPIC_ID]);
  }, 60_000);

  it('E10: with storyPr "always" each story has a PR', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, pipeline: { epic: { ...DEFAULT_EPIC, storyPr: 'always' } } }, async (h) => {
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.mergeKinds).toEqual(['pr']);
    expect(r.prsOpened).toEqual([r.ids.get('a')]);
  }, 60_000);

  it('E11: autoSplit with one story keeps the task a task', async () => {
    const r = await runEpic(
      {
        asTask: true,
        plan: { stories: [story('a')] },
        pipeline: { epic: { ...DEFAULT_EPIC, autoSplit: true } },
      },
      async (h) => {
        await h.waitEpic('spec_review');
        await h.approve(1);
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.madeEpic).toEqual([]);
    expect(r.calls.map((c) => c.step.role).sort()).toEqual(['code', 'plan', 'qa', 'review', 'spec']);
    expect(r.calls[0]?.specMode).toBe('split');
    expect(r.result).toMatchObject({ merged: true });
  }, 60_000);

  it('E12: autoSplit with more stories makes the task an epic, and the plan goes to review', async () => {
    const r = await runEpic(
      {
        asTask: true,
        plan: { stories: [story('a'), story('b', ['a'])] },
        pipeline: { baselineCheck: true, epic: { ...DEFAULT_EPIC, autoSplit: true } },
      },
      async (h) => {
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    expect(r.madeEpic).toEqual([EPIC_ID]);
    expect(r.earlyChecks).toHaveLength(2);
    expect(r.earlyChecks).not.toContain(EPIC_ID);
    expect(r.calls.filter((c) => c.step.role === 'plan')).toHaveLength(1);
    expect(r.order).toEqual(['a', 'b']);
    expect(r.result).toMatchObject({ merged: true });
  }, 60_000);
});
