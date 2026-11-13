import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Runtime, DefaultLogger, Worker } from '@temporalio/worker';
import { Context } from '@temporalio/activity';
import { CancelledFailure } from '@temporalio/common';
import { defaultPipeline, type Finding, type TaskState } from '@ai-factory/shared';
import type { StepResult } from '../src/temporal/activities';
import { retrySignal, stopSignal, taskWorkflow } from '../src/temporal/workflows';

type StepInput = { taskId: number; step: { name: string }; round: number; findings: Finding[] };
type Behavior = (input: StepInput, call: number) => Promise<StepResult> | StepResult;

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger('WARN') });
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await env?.teardown();
});

const ok = (step: string, findings: Finding[] = []): StepResult => ({
  step,
  outcome: 'succeeded',
  summary: 'ok',
  findings,
});
const blocking: Finding = { source: 'review', severity: 'blocking', title: 'bug' };

/** Runs one workflow with fake activities. Returns the recorded states and the step calls. */
async function runWorkflow(
  behaviors: Partial<Record<string, Behavior>>,
  drive?: (h: { signal: (s: 'stop' | 'retry') => Promise<void>; waitState: (s: TaskState) => Promise<void> }) => Promise<void>,
) {
  const states: { state: TaskState; step: string | null; round: number }[] = [];
  const calls: StepInput[] = [];
  const counts: Record<string, number> = {};
  const taskQueue = `test-${Math.random().toString(36).slice(2)}`;

  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    maxHeartbeatThrottleInterval: '100ms',
    defaultHeartbeatThrottleInterval: '100ms',
    workflowsPath: fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url)),
    activities: {
      async recordState(s: { state: TaskState; step: string | null; round: number }) {
        states.push({ state: s.state, step: s.step, round: s.round });
      },
      async openPullRequest(i: { draft: boolean }) {
        return { note: i.draft ? 'draft' : 'pr' };
      },
      async runAgentStep(input: StepInput) {
        calls.push(input);
        const n = (counts[input.step.name] = (counts[input.step.name] ?? 0) + 1);
        const b = behaviors[input.step.name];
        return b ? b(input, n) : ok(input.step.name);
      },
    },
  });

  const workflowId = `wf-${taskQueue}`;
  const result = await worker.runUntil(async () => {
    const handle = await env.client.workflow.start(taskWorkflow, {
      taskQueue,
      workflowId,
      args: [{ taskId: 1, pipeline: defaultPipeline('simulated') }],
    });
    if (drive) {
      await drive({
        signal: (s) => handle.signal(s === 'stop' ? stopSignal : retrySignal),
        waitState: async (s) => {
          for (let i = 0; i < 400 && !states.some((x) => x.state === s); i++) await new Promise((r) => setTimeout(r, 25));
          if (!states.some((x) => x.state === s)) throw new Error(`State ${s} did not come`);
        },
      });
    }
    return handle.result();
  });
  return { result, states: states.map((s) => s.state), calls, counts };
}

describe('taskWorkflow', () => {
  it('goes spec → code → review and QA → PR', async () => {
    const { result, states, counts } = await runWorkflow({});
    expect(states).toEqual(['queued', 'spec_running', 'coding', 'reviewing', 'pr_ready']);
    expect(counts).toEqual({ spec: 1, code: 1, review: 1, qa: 1 });
    expect(result).toEqual({ draft: false, rounds: 0, openFindings: 0 });
  });

  it('sends blocking findings back to the code step', async () => {
    const { result, calls, counts } = await runWorkflow({
      review: (i, n) => ok('review', n === 1 ? [blocking] : []),
    });
    expect(counts.code).toBe(2);
    const secondCode = calls.filter((c) => c.step.name === 'code')[1]!;
    expect(secondCode.round).toBe(1);
    expect(secondCode.findings).toEqual([blocking]);
    expect(result.draft).toBe(false);
  });

  it('opens a draft PR at the round limit', async () => {
    const { result, counts } = await runWorkflow({ qa: () => ok('qa', [{ ...blocking, source: 'qa' }]) });
    // One first code step and 3 fix rounds.
    expect(counts.code).toBe(4);
    expect(result).toEqual({ draft: true, rounds: 3, openFindings: 1 });
  });

  it('waits after a failure and continues after retry', async () => {
    const { states, counts } = await runWorkflow(
      { code: (_i, n) => (n === 1 ? { step: 'code', outcome: 'failed', summary: 'tests failed', findings: [] } : ok('code')) },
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
});
