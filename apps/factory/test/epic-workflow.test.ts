import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { defaultPipeline, type EpicPlan, type Pipeline, type TaskState } from '@ai-factory/shared';
import type { StepInput, StepResult } from '../src/temporal/activities';
import {
  approveSpecSignal,
  cancelSignal,
  type EpicAction,
  epicActionSignal,
  epicWorkflow,
  prEventSignal,
} from '../src/temporal/workflows';

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger('WARN') });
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
  /** The plan of the second plan version, after "replan". */
  replan?: EpicPlan;
  pipeline?: Partial<Pipeline>;
  /** mergeStory finds a conflict this number of times for the story. */
  mergeConflicts?: Record<string, number>;
  /** The code step of the story fails for good: the harness cancels the story. */
  cancelStory?: string;
  syncConflicts?: number;
}

async function runEpic(opts: Opts, drive?: (h: Driver) => Promise<void>) {
  const taskQueue = `epic-${Math.random().toString(36).slice(2)}`;
  const states: { taskId: number; state: TaskState; step: string | null }[] = [];
  const calls: StepInput[] = [];
  const merges: number[] = [];
  const syncs: number[] = [];
  const epicPrs: number[] = [];
  const fixes: number[] = [];
  const skips: number[] = [];
  const pipeline: Pipeline = { ...defaultPipeline('simulated'), specApproval: 'manual', ...opts.pipeline };
  let planVersion = 0;
  const specVersions: Record<number, number> = {};
  const mergeConflicts = { ...opts.mergeConflicts };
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

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowsPath: fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url)),
    activities: {
      async recordState(s: { taskId: number; state: TaskState; step: string | null }) {
        states.push({ taskId: s.taskId, state: s.state, step: s.step });
      },
      async loadPipeline() {
        return { ok: true, pipeline };
      },
      async runAgentStep(input: StepInput): Promise<StepResult> {
        calls.push(input);
        const ok: StepResult = { step: input.step.name, outcome: 'succeeded', summary: 'ok', findings: [] };
        if (input.step.role === 'plan') {
          planVersion++;
          plans[planVersion] = planVersion > 1 && opts.replan ? opts.replan : (opts.plan ?? { stories: [] });
          return { ...ok, specVersion: planVersion, mermaidErrors: 0, openQuestions: null };
        }
        if (input.step.role === 'spec') {
          specVersions[input.taskId] = (specVersions[input.taskId] ?? 0) + 1;
          return { ...ok, specVersion: specVersions[input.taskId], mermaidErrors: 0 };
        }
        if (input.step.role === 'code' && keyOf.get(input.taskId) === opts.cancelStory) {
          return { ...ok, outcome: 'failed', error: 'boom' };
        }
        return ok;
      },
      async commitSpec() {
        return { path: 'p', sha: 's' };
      },
      async startEpic(i: { version: number }) {
        const plan = plans[i.version] ?? { stories: [] };
        return { plan, stories: plan.stories.map((s) => refFor(s.key)) };
      },
      async syncEpic() {
        syncs.push(Date.now());
        if (syncConflicts > 0) {
          syncConflicts--;
          return { conflict: 'main has a conflict' };
        }
        return { conflict: null };
      },
      async openPullRequest() {
        return { note: 'pr' };
      },
      async mergeStory(i: { taskId: number }) {
        const key = keyOf.get(i.taskId) ?? '';
        if ((mergeConflicts[key] ?? 0) > 0) {
          mergeConflicts[key] = (mergeConflicts[key] ?? 0) - 1;
          return { merged: false, conflict: 'conflict' };
        }
        merges.push(i.taskId);
        return { merged: true, note: 'merged' };
      },
      async openEpicPr(i: { prRound: number }) {
        epicPrs.push(i.prRound);
        return { note: 'final PR' };
      },
      async startPrRound() {
        return { reviewers: ['alice'], comments: 1, override: null };
      },
      async createFixStory(i: { prRound: number }) {
        fixes.push(i.prRound);
        return refFor(`fix-${i.prRound}`);
      },
      async createSyncStory(i: { n: number }) {
        return refFor(`sync-${i.n}`);
      },
      async skipStory(i: { taskId: number }) {
        skips.push(i.taskId);
      },
      async recordDecision() {},
      async acceptRecommended() {
        return { accepted: false };
      },
      async answerPrRound() {
        return { note: 'replies' };
      },
    },
  });

  const workflowId = `wf-${taskQueue}`;
  const epicStates = () => states.filter((s) => s.taskId === EPIC_ID);
  const result = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(epicWorkflow, {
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
      cancel: () => handle.signal(cancelSignal),
      merged: () => handle.signal(prEventSignal, { kind: 'merged' }),
      review: (id) => handle.signal(prEventSignal, { kind: 'review', reviewIds: [id] }),
      cancelStory: async (key) => {
        await env.client.workflow.getHandle(`wf-${taskQueue}/${key}`).signal(cancelSignal);
      },
      waitEpic: (s, n = 1) => waitFor(`Epic state ${s}`, () => epicStates().filter((x) => x.state === s).length >= n),
      waitStory: (key, s) =>
        waitFor(`State ${s} of ${key}`, () => states.some((x) => x.taskId === ids.get(key) && x.state === s)),
    };
    await driver.waitEpic('spec_review');
    await driver.approve(1);
    if (drive) await drive(driver);
    return handle.result();
  });
  const order = merges.map((id) => keyOf.get(id));
  return {
    result,
    order,
    states,
    epicStates: epicStates().map((s) => s.state),
    calls,
    syncs,
    epicPrs,
    fixes,
    skips,
    ids,
  };
}

interface Driver {
  epic: (a: EpicAction) => Promise<void>;
  approve: (version: number) => Promise<void>;
  cancel: () => Promise<void>;
  merged: () => Promise<void>;
  review: (id: number) => Promise<void>;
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
    // A sync before each wave after the first one: api+cli, then docs.
    expect(r.syncs.length).toBe(2);
    expect(r.epicPrs).toEqual([0]);
    const planRun = r.calls.find((c) => c.step.role === 'plan');
    expect(planRun?.specMode).toBe('new');
    // The stories use the automatic spec approval of the epic settings.
    expect(r.states.filter((s) => s.taskId !== EPIC_ID && s.state === 'spec_review')).toEqual([]);
  }, 60_000);

  it('E2: does not run two stories with a common area at the same time', async () => {
    const plan = {
      stories: [story('a', [], ['src/db']), story('b', [], ['src/db/store.ts']), story('c', [], ['src/cli'])],
    };
    const r = await runEpic(
      { plan, pipeline: { epic: { maxParallelStories: 3, storySpecApproval: 'auto', maxConflictRounds: 2 } } },
      async (h) => {
        await h.waitEpic('pr_ready');
        await h.merged();
      },
    );
    const codeStarts = r.calls.filter((c) => c.step.role === 'code').map((c) => c.taskId);
    const [a, b] = [r.ids.get('a'), r.ids.get('b')];
    expect(codeStarts.indexOf(b ?? -1)).toBeGreaterThan(codeStarts.indexOf(a ?? -1));
    expect(r.order.indexOf('b')).toBeGreaterThan(r.order.indexOf('a'));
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
    expect(r.order).toEqual(['a']);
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

  it('E5: a sync conflict blocks the epic. "retry_sync" syncs again', async () => {
    const plan = { stories: [story('a'), story('b', ['a'])] };
    const r = await runEpic({ plan, syncConflicts: 1 }, async (h) => {
      await h.waitEpic('epic_blocked');
      await h.epic({ action: 'retry_sync' });
      await h.waitEpic('pr_ready');
      await h.merged();
    });
    expect(r.syncs.length).toBe(2);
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
    expect(r.order).toEqual(['a', 'fix-1']);
    expect(r.epicPrs).toEqual([0, 1]);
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

  it('E8: "cancel" of the epic cancels the running stories', async () => {
    const plan = { stories: [story('a')] };
    const r = await runEpic({ plan, cancelStory: 'a' }, async (h) => {
      await h.waitStory('a', 'failed');
      await h.cancel();
    });
    expect(r.result).toEqual({ merged: false, cancelled: true, stories: 1 });
    expect(r.states.some((s) => s.taskId === r.ids.get('a') && s.state === 'cancelled')).toBe(true);
  }, 60_000);
});
