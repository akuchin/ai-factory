/**
 * Workflow code. It only decides the order of the steps.
 * Rule: no files, no network, no clock here. All work with the outside world is in activities.
 * Temporal runs this code again from the history after a restart, so it must be deterministic.
 */
import {
  ActivityCancellationType,
  CancellationScope,
  condition,
  defineQuery,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import type { Finding, Pipeline, PipelineStep, TaskState } from '@ai-factory/shared';
import type { Activities, StepResult } from './activities';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const stateQuery = defineQuery<{ state: TaskState; step: string | null; round: number }>('state');

export interface TaskWorkflowInput {
  taskId: number;
  pipeline: Pipeline;
}

export interface TaskWorkflowResult {
  draft: boolean;
  rounds: number;
  openFindings: number;
}

const { recordState, openPullRequest } = proxyActivities<Activities>({
  startToCloseTimeout: '1 minute',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 20 },
});

function agentStep(step: PipelineStep) {
  return proxyActivities<Activities>({
    // The agent stops itself at maxSeconds. This timeout is the last guard.
    startToCloseTimeout: `${step.maxSeconds + 600} seconds`,
    // A lost worker shows as a missing heartbeat. Temporal then starts the step again.
    heartbeatTimeout: '15 seconds',
    // The workflow waits until the run reports that it stopped. The log then ends correctly.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    // Retries are only for infrastructure errors. An agent failure is a result, not an error.
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 10 },
  }).runAgentStep;
}

export async function taskWorkflow(input: TaskWorkflowInput): Promise<TaskWorkflowResult> {
  const { taskId, pipeline } = input;
  let stopRequested = false;
  let retryRequested = false;
  let running: CancellationScope | null = null;
  let current: { state: TaskState; step: string | null; round: number } = { state: 'queued', step: null, round: 0 };
  let round = 0;

  setHandler(stopSignal, () => {
    stopRequested = true;
    running?.cancel();
  });
  setHandler(retrySignal, () => {
    retryRequested = true;
  });
  setHandler(stateQuery, () => current);

  async function setState(state: TaskState, step: string | null, extra: { note?: string; error?: string } = {}) {
    current = { state, step, round };
    await recordState({ taskId, state, step, round, ...extra });
  }

  /**
   * Runs the steps at the same time. After a failure or "Stop", it waits for "Retry"
   * and runs the steps again from the last checkpoint.
   */
  async function phase(steps: PipelineStep[], findings: Finding[]): Promise<StepResult[]> {
    const stepName = steps.map((s) => s.name).join('+');
    for (;;) {
      if (stopRequested) {
        await setState('stopped', stepName, { error: 'Stopped by a person.' });
      } else {
        await setState(steps[0]!.state, stepName);
        const scope = new CancellationScope();
        running = scope;
        const settled = await scope.run(() =>
          Promise.allSettled(
            steps.map((s) => agentStep(s)({ taskId, step: s, round, findings: s.role === 'code' ? findings : [] })),
          ),
        );
        running = null;

        const errors = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        const results = settled
          .filter((r): r is PromiseFulfilledResult<StepResult> => r.status === 'fulfilled')
          .map((r) => r.value);

        if (stopRequested || errors.some((e) => isCancellation(e.reason))) {
          await setState('stopped', stepName, { error: 'Stopped by a person.' });
        } else if (errors.length > 0) {
          await setState('failed', stepName, { error: `Infrastructure error: ${describe(errors[0]!.reason)}` });
        } else {
          const failed = results.find((r) => r.outcome !== 'succeeded');
          if (!failed) return results;
          await setState('failed', stepName, { error: `${failed.step}: ${failed.error ?? failed.summary}` });
        }
      }
      await condition(() => retryRequested);
      retryRequested = false;
      stopRequested = false;
    }
  }

  await setState('queued', null);

  await phase([pipeline.spec], []);
  // Stage 1 approves the spec automatically. Stage 3 adds the review in the dashboard (spec_review).

  let findings: Finding[] = [];
  let allFindings: Finding[] = [];
  let draft = false;
  for (;;) {
    await phase([pipeline.code], findings);
    const results = await phase(pipeline.checks, []);
    allFindings = results.flatMap((r) => r.findings);
    const blocking = allFindings.filter((f) => f.severity === 'blocking');
    if (blocking.length === 0) break;
    if (round >= pipeline.maxFixRounds) {
      draft = true;
      break;
    }
    findings = blocking;
    round++;
  }

  const pr = await openPullRequest({ taskId, draft, findings: allFindings });
  await setState('pr_ready', null, { note: pr.note });
  const openFindings = draft ? allFindings.filter((f) => f.severity === 'blocking').length : 0;
  return { draft, rounds: round, openFindings };
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    return cause instanceof Error ? `${err.message}: ${cause.message}` : err.message;
  }
  return String(err);
}
