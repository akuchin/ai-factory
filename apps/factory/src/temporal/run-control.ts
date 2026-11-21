import type { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import {
  type Emit,
  type Finding,
  type PipelineStep,
  type RunOutcome,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { AgentResult } from '../agent/types';
import { STOPPED_RUN_ERROR } from '../db/runs';
import type { Store } from '../db/store';
import type { RunEventLog } from '../events/log';
import { SecretError } from '../secrets';
import { errorMessage } from '../util';
import type { StepResult } from './deps';
import { HEARTBEAT_INTERVAL_MS } from './heartbeat';

type AbortReason = 'stop' | 'shutdown' | 'time_limit' | 'cost_limit';

export interface RunControl {
  signal: AbortSignal;
  /** The first reason wins. */
  stop(r: AbortReason): void;
  reason(): AbortReason | null;
  usage(): Usage;
  /** Also stops the run above the cost limit. */
  emit: Emit;
  /** Safe to call more than one time. */
  stopTimeLimit(): void;
  /** Clears the heartbeat and the time limit. The owner calls it one time, when the activity ends. */
  dispose(): void;
}

export function startControl(ctx: Context, step: PipelineStep, events: RunEventLog, runId: string): RunControl {
  const abort = new AbortController();
  let reason: AbortReason | null = null;
  let usage: Usage = ZERO_USAGE;
  const stop = (r: AbortReason) => {
    if (!abort.signal.aborted) {
      reason = r;
      abort.abort(r);
    }
  };
  ctx.cancellationSignal.addEventListener('abort', () =>
    stop(ctx.cancellationDetails?.cancelRequested ? 'stop' : 'shutdown'),
  );
  const heartbeat = setInterval(() => ctx.heartbeat({ runId }), HEARTBEAT_INTERVAL_MS);
  const timeLimit = setTimeout(() => stop('time_limit'), step.maxSeconds * 1000);
  return {
    signal: abort.signal,
    stop,
    reason: () => reason,
    usage: () => usage,
    emit: (source, body) => {
      events.emit(source, body);
      if (body.type === 'usage') {
        usage = body.usage;
        if (body.usage.costUsd > step.maxCostUsd) stop('cost_limit');
      }
    },
    stopTimeLimit: () => clearTimeout(timeLimit),
    dispose: () => {
      clearInterval(heartbeat);
      clearTimeout(timeLimit);
    },
  };
}

type AbortDecision =
  | { kind: 'cancel' }
  | { kind: 'shutdown' }
  | { kind: 'limit'; error: string }
  | { kind: 'secret'; error: string }
  | { kind: 'infra'; error: string }
  | { kind: 'continue'; result: AgentResult };

export function decideAbort(
  reason: AbortReason | null,
  thrown: unknown,
  result: AgentResult | null,
  step: Pick<PipelineStep, 'maxSeconds' | 'maxCostUsd'>,
): AbortDecision {
  if (reason === 'stop') return { kind: 'cancel' };
  if (reason === 'shutdown') return { kind: 'shutdown' };
  if (reason === 'time_limit')
    return { kind: 'limit', error: `The step went above the time limit of ${step.maxSeconds} s.` };
  if (reason === 'cost_limit')
    return { kind: 'limit', error: `The step went above the cost limit of $${step.maxCostUsd}.` };
  if (thrown instanceof SecretError) return { kind: 'secret', error: thrown.message };
  if (thrown || !result) return { kind: 'infra', error: `Infrastructure error: ${errorMessage(thrown)}` };
  return { kind: 'continue', result };
}

type FinishRun = (
  state: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
  outcome: RunOutcome | 'interrupted',
  r: { summary?: string; error?: string; findings?: Finding[]; usage?: Usage; evidence?: string },
) => Promise<void>;

export function makeFinish(
  store: Store,
  runId: string,
  control: RunControl,
  durationMs: number,
  model: string | undefined,
): FinishRun {
  return async (state, outcome, r) => {
    const usage = r.usage ?? control.usage();
    await store.finishRun(runId, {
      state,
      summary: r.summary,
      error: r.error,
      findings: r.findings ?? [],
      usage,
      durationMs,
      evidence: r.evidence,
      model,
    });
    control.emit('factory', { type: 'run.finished', outcome, durationMs, usage, error: r.error });
  };
}

export async function classifyAbort(
  step: PipelineStep,
  control: RunControl,
  thrown: unknown,
  result: AgentResult | null,
  finish: FinishRun,
): Promise<{ done: StepResult } | { result: AgentResult }> {
  const d = decideAbort(control.reason(), thrown, result, step);
  const failed = (error: string): { done: StepResult } => ({
    done: { step: step.name, outcome: 'failed', summary: error, findings: [], error },
  });
  switch (d.kind) {
    case 'cancel':
      await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
      throw new CancelledFailure('Stopped by a person.');
    case 'shutdown':
      await finish('interrupted', 'interrupted', { error: STOPPED_RUN_ERROR });
      throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
    // The factory saves nothing from a run above a limit.
    case 'limit':
    // A problem of factory.yaml or of a secret file. A repeat gives the same error: a person fixes it and uses Retry.
    case 'secret':
      await finish('failed', 'failed', { error: d.error });
      return failed(d.error);
    case 'infra':
      // Temporal starts the step again.
      await finish('failed', 'failed', { error: d.error });
      throw thrown;
    case 'continue':
      return { result: d.result };
  }
}
