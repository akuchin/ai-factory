import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Runtime, DefaultLogger, Worker } from '@temporalio/worker';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { defaultPipeline, type Finding, type Pipeline, type TaskState } from '@ai-factory/shared';
import type { StepInput, StepResult } from '../src/temporal/activities';
import {
  approveSpecSignal,
  cancelSignal,
  requestChangesSignal,
  resolveProblemSignal,
  retrySignal,
  stopSignal,
  taskWorkflow,
} from '../src/temporal/workflows';

type Behavior = (input: StepInput, call: number) => Promise<StepResult> | StepResult;

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger('WARN') });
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
const blocking: Finding = { source: 'review', severity: 'blocking', title: 'bug' };
const checkFinding: Finding = { source: 'check', severity: 'blocking', title: 'The check failed with exit code 1' };

type Signal =
  | 'stop'
  | 'retry'
  | 'cancel'
  | 'requestChanges'
  | { approve: number }
  | { resolve: 'change_spec' | 'continue'; instruction?: string };

interface Driver {
  signal: (s: Signal) => Promise<void>;
  /** Waits until the state comes the n-th time. */
  waitState: (s: TaskState, n?: number) => Promise<void>;
  /** The calls of acceptRecommended up to now. */
  accepts: () => number;
}

async function runWorkflow(
  behaviors: Partial<Record<string, Behavior>>,
  drive?: (h: Driver) => Promise<void>,
  opts: {
    pipeline?: Partial<Pipeline>;
    pipelineErrors?: number;
    prErrors?: number;
    slowState?: TaskState;
    acceptRecommended?: boolean;
  } = {},
) {
  const states: { state: TaskState; step: string | null; round: number }[] = [];
  const calls: StepInput[] = [];
  const counts: Record<string, number> = {};
  const commits: number[] = [];
  const approvals: (string | null)[] = [];
  let accepts = 0;
  const decisions: { action: string; instruction: string | null; specChanges: number }[] = [];
  const taskQueue = `test-${Math.random().toString(36).slice(2)}`;
  let specVersion = 0;
  let pipelineErrors = opts.pipelineErrors ?? 0;
  let prErrors = opts.prErrors ?? 0;
  let slowPending = opts.slowState !== undefined;
  const pipeline: Pipeline = { ...defaultPipeline('simulated'), specApproval: 'auto', ...opts.pipeline };

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    maxHeartbeatThrottleInterval: '100ms',
    defaultHeartbeatThrottleInterval: '100ms',
    workflowsPath: fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url)),
    activities: {
      async recordState(s: { state: TaskState; step: string | null; round: number }) {
        states.push({ state: s.state, step: s.step, round: s.round });
        if (slowPending && s.state === opts.slowState) {
          slowPending = false;
          await new Promise((r) => setTimeout(r, 500));
        }
      },
      async openPullRequest(i: { draft: boolean }) {
        if (prErrors > 0) {
          prErrors--;
          throw ApplicationFailure.nonRetryable('Resource not accessible by personal access token');
        }
        return { note: i.draft ? 'draft' : 'pr' };
      },
      async loadPipeline() {
        if (pipelineErrors > 0) {
          pipelineErrors--;
          return { ok: false, error: 'pipeline.yaml is not correct' };
        }
        return { ok: true, pipeline };
      },
      async commitSpec(i: { version: number; by?: string }) {
        commits.push(i.version);
        approvals.push(i.by ?? null);
        return { path: 'docs/specs/1-t.md', sha: 'abc' };
      },
      async acceptRecommended() {
        accepts++;
        return { accepted: opts.acceptRecommended ?? true };
      },
      async recordDecision(d: { action: string; instruction: string | null; specChanges: number }) {
        decisions.push(d);
      },
      async runAgentStep(input: StepInput) {
        calls.push(input);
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
  const result = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(taskWorkflow, { taskQueue, workflowId, args: [{ taskId: 1 }] });
    if (drive) {
      await drive({
        signal: async (s) => {
          if (s === 'stop') return handle.signal(stopSignal);
          if (s === 'retry') return handle.signal(retrySignal);
          if (s === 'cancel') return handle.signal(cancelSignal);
          if (s === 'requestChanges') return handle.signal(requestChangesSignal);
          if ('approve' in s) return handle.signal(approveSpecSignal, { version: s.approve });
          return handle.signal(resolveProblemSignal, { action: s.resolve, instruction: s.instruction ?? null });
        },
        accepts: () => accepts,
        waitState: async (s, n = 1) => {
          const seen = () => states.filter((x) => x.state === s).length >= n;
          for (let i = 0; i < 400 && !seen(); i++) await new Promise((r) => setTimeout(r, 25));
          if (!seen())
            throw new Error(`State ${s} did not come ${n} times. States: ${states.map((x) => x.state).join(', ')}`);
        },
      });
    }
    return handle.result();
  });
  return { result, states: states.map((s) => s.state), calls, counts, commits, decisions, approvals, accepts };
}

// The gate cases (spec approval, round limit, protected files, blocked run, old approval) are in .ai-factory/gates/.
describe('taskWorkflow', () => {
  it('goes spec → code → review and QA → PR with automatic approval', async () => {
    const { result, states, counts, commits } = await runWorkflow({});
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'reviewing', 'pr_ready']);
    expect(counts).toEqual({ spec: 1, code: 1, review: 1, qa: 1 });
    expect(commits).toEqual([1]);
    expect(result).toEqual({ draft: false, rounds: 0, openFindings: 0 });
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

  it('stops a running step and continues after retry', async () => {
    const { states, counts } = await runWorkflow(
      {
        code: async (_i, n) => {
          if (n > 1) return ok('code');
          // The first run waits until "Stop". The heartbeat delivers the cancellation.
          const ctx = Context.current();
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
        await waitState('coding');
        await new Promise((r) => setTimeout(r, 300));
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

  it('starts one automatic run for a Mermaid error', async () => {
    const { calls, states } = await runWorkflow(
      // Each version has an error. The factory starts only one automatic run, then the person decides.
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
    const { states, approvals, accepts } = await runWorkflow({ spec: withQuestions(2) }, undefined, questions(30));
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
        // The driver waits in real time, so the test moves the workflow clock past the timeout.
        await env.sleep('31 minutes');
        for (let i = 0; i < 400 && accepts() === 0; i++) await new Promise((r) => setTimeout(r, 25));
        await signal({ approve: 1 });
      },
      { ...questions(30), acceptRecommended: false },
    );
    expect(accepts).toBe(1);
    expect(approvals).toEqual(['person']);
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
      async ({ signal, waitState }) => {
        await waitState('spec_review');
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

  it('marks the approval of the "auto" mode', async () => {
    const { approvals } = await runWorkflow({});
    expect(approvals).toEqual(['auto']);
  });
});

describe('wrong spec during the code step', () => {
  const blocked = (_i: StepInput, n: number): StepResult =>
    n === 1 ? { step: 'code', outcome: 'blocked', summary: 'R2 and R3 conflict', findings: [] } : ok('code');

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
      async ({ signal, waitState }) => {
        await waitState('needs_spec_change');
        await signal({ resolve: 'change_spec' });
        await new Promise((r) => setTimeout(r, 300));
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
