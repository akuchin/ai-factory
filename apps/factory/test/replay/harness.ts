import { fileURLToPath } from 'node:url';
import type { Pipeline, TaskState } from '@ai-factory/shared';
import { Context } from '@temporalio/activity';
import { CancelledFailure, defaultPayloadConverter, type SignalDefinition } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowHandle } from '@temporalio/client';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { storyWorkflowId } from '../../src/temporal/epic';
import type { StepResult } from '../../src/temporal/activities';
import type { TaskWorkflowInput } from '../../src/temporal/workflows';
import { DEFAULT_EPIC, defaultPipeline } from '../helpers/defaults';
import type { AnyStepInput } from '../helpers/step-types';

export interface StateEntry {
  state: TaskState;
  step: string | null;
  round: number;
}

export interface Driver {
  // biome-ignore lint/suspicious/noExplicitAny: the signal argument types differ for each definition
  signal: (definition: SignalDefinition<any[]>, ...args: any[]) => Promise<void>;
  waitState: (state: TaskState, n?: number) => Promise<void>;
}

export interface Scenario {
  name: string;
  workflow: 'taskWorkflow' | 'epicWorkflow';
  input: TaskWorkflowInput;
  activities: (states: StateEntry[]) => Record<string, (...args: never[]) => unknown>;
  /** Story keys of an epic. The harness also saves the history of each story workflow. */
  children?: string[];
  drive: (driver: Driver, states: StateEntry[]) => Promise<void>;
  /** Patch IDs that the history must contain as markers. A scenario that left the patched path fails the recording. */
  patches?: string[];
  /** Throws when the scenario did not run as planned. It runs before the history is returned. */
  verify?: (states: StateEntry[], result: unknown) => void;
}

type Behavior = (input: AnyStepInput, call: number) => Promise<StepResult> | StepResult;

export interface FakeTaskOptions {
  behaviors?: Partial<Record<string, Behavior>>;
  pipeline?: Partial<Pipeline>;
  activities?: Record<string, (...args: never[]) => unknown>;
}

/** A step that runs until the activity is cancelled by a stop or a cancel. */
export async function untilCancelled(): Promise<StepResult> {
  const ctx = Context.current();
  for (;;) {
    ctx.heartbeat();
    try {
      await ctx.sleep(50);
    } catch {
      throw new CancelledFailure('stopped');
    }
  }
}

export function fakeTaskActivities(opts: FakeTaskOptions = {}): Scenario['activities'] {
  return (states) => {
    const counts: Record<string, number> = {};
    let specVersion = 0;
    // The split check has its own tests in epic-workflow.test.ts. Scenarios start with the spec step.
    const pipeline: Pipeline = {
      ...defaultPipeline('simulated'),
      epic: { ...DEFAULT_EPIC, autoSplit: false },
      ...opts.pipeline,
    };
    return {
      async recordState(s: StateEntry) {
        states.push({ state: s.state, step: s.step, round: s.round });
      },
      async loadPipeline() {
        return { ok: true, pipeline };
      },
      async commitSpec() {
        return { path: 'docs/specs/1-t.md', sha: 'abc' };
      },
      async translateSpec() {
        return { ok: true };
      },
      async acceptRecommended() {
        return { accepted: true };
      },
      async startPrRound() {
        return { reviewers: ['alice'], comments: 1, override: null };
      },
      async answerPrRound() {
        return { note: 'replies' };
      },
      async recordDecision() {},
      async openPullRequest(i: { draft: boolean }) {
        return { note: i.draft ? 'draft' : 'pr' };
      },
      async runAgentStep(input: AnyStepInput) {
        const n = (counts[input.step.name] ?? 0) + 1;
        counts[input.step.name] = n;
        const b = opts.behaviors?.[input.step.name];
        const r: StepResult = b
          ? await b(input, n)
          : { step: input.step.name, outcome: 'succeeded', summary: 'ok', findings: [] };
        if (input.step.role === 'spec' && r.outcome === 'succeeded')
          return { mermaidErrors: 0, ...r, specVersion: ++specVersion };
        return r;
      },
      ...opts.activities,
    } as unknown as Record<string, (...args: never[]) => unknown>;
  };
}

let runtimeInstalled = false;

export interface RecordedHistory {
  name: string;
  history: Awaited<ReturnType<WorkflowHandle['fetchHistory']>>;
}

export async function recordScenario(scenario: Scenario): Promise<RecordedHistory[]> {
  if (!runtimeInstalled) {
    Runtime.install({ logger: new DefaultLogger('WARN') });
    runtimeInstalled = true;
  }
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const states: StateEntry[] = [];
    const taskQueue = `record-${Math.random().toString(36).slice(2)}`;
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      maxHeartbeatThrottleInterval: '100ms',
      defaultHeartbeatThrottleInterval: '100ms',
      workflowsPath: fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url)),
      activities: scenario.activities(states),
    });
    return await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(scenario.workflow, {
        taskQueue,
        workflowId: `wf-${taskQueue}`,
        args: [scenario.input],
      });
      await scenario.drive(
        {
          signal: (definition, ...args) => handle.signal(definition, ...args),
          waitState: async (state, n = 1) => {
            const seen = () => states.filter((x) => x.state === state).length >= n;
            for (let i = 0; i < 400 && !seen(); i++) await new Promise((r) => setTimeout(r, 25));
            if (!seen())
              throw new Error(
                `State ${state} did not come ${n} times. States: ${states.map((x) => x.state).join(', ')}`,
              );
          },
        },
        states,
      );
      const result = await handle.result();
      scenario.verify?.(states, result);
      const history = await handle.fetchHistory();
      checkPatches(scenario, history);
      const recorded: RecordedHistory[] = [{ name: scenario.name, history }];
      for (const key of scenario.children ?? []) {
        const child = env.client.workflow.getHandle(storyWorkflowId(handle.workflowId, key));
        recorded.push({ name: `${scenario.name}--${key}`, history: await child.fetchHistory() });
      }
      return recorded;
    });
  } finally {
    await env.teardown();
  }
}

function checkPatches(scenario: Scenario, history: Awaited<ReturnType<WorkflowHandle['fetchHistory']>>) {
  const found = new Set<string>();
  for (const e of history.events ?? []) {
    const attrs = e.markerRecordedEventAttributes;
    if (attrs?.markerName !== 'core_patch') continue;
    const payload = attrs.details?.['patch-data']?.payloads?.[0];
    if (payload) found.add((defaultPayloadConverter.fromPayload(payload) as { id: string }).id);
  }
  for (const id of scenario.patches ?? [])
    if (!found.has(id)) throw new Error(`The history of ${scenario.name} has no marker of the patch ${id}.`);
}
