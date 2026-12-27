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
import { type SetupPhase, type SetupProgress, SHUTDOWN_ABORT } from '../runner/types';
import { STOPPED_RUN_ERROR } from '../db/runs';
import type { Store } from '../db/store';
import type { RunEventLog } from '../events/log';
import { SecretError } from '../secrets';
import { errorMessage } from '../util';
import { INFRA_FAILURE, SETUP_LIMIT_FAILURE } from './failures';
import type { StepResult } from './step-types';
import { HEARTBEAT_INTERVAL_MS } from './heartbeat';

type AbortReason = 'stop' | typeof SHUTDOWN_ABORT | 'time_limit' | 'cost_limit' | 'setup_limit';

const PHASE_TEXT: Record<SetupPhase, string> = {
  tools_lock: 'the lock of the tools',
  tools_install: 'the installation of the tools',
  docker_daemon: 'the start of the Docker daemon of the run',
  container: 'the start of the container',
  copy: 'the copy of the input',
  repository_setup: 'the setup of the repository',
};

function setupLimitError(runner: string, seconds: number, phase: SetupPhase): string {
  const limit = seconds % 60 === 0 ? `${seconds / 60} minutes` : `${Math.round(seconds * 1000) / 1000} seconds`;
  return `The setup of the workspace on runner ${runner} did not end in ${limit}. Phase: ${PHASE_TEXT[phase]}.`;
}

export interface RunControl {
  signal: AbortSignal;
  stop(r: AbortReason): void;
  reason(): AbortReason | null;
  usage(): Usage;
  line(): number;
  emit: Emit;
  startTimeLimit(): void;
  startSetup(runnerName: string, limitSeconds: number): void;
  setupPhase: SetupProgress;
  endSetup(): void;
  setupError(): string | null;
  stopTimeLimit(): void;
  dispose(): void;
}

interface ResumeOptions {
  startedAt: number;
  loggedLine: number;
}

export function startControl(
  ctx: Context,
  step: Pick<PipelineStep, 'maxSeconds' | 'maxCostUsd'>,
  events: RunEventLog,
  runId: string,
  resume?: ResumeOptions,
  timeLimitAtSlot = false,
): RunControl {
  const abort = new AbortController();
  let line = resume?.loggedLine ?? 0;
  let reason: AbortReason | null = null;
  let usage: Usage = ZERO_USAGE;
  const stop = (r: AbortReason) => {
    if (!abort.signal.aborted) {
      reason = r;
      abort.abort(r);
    }
  };
  ctx.cancellationSignal.addEventListener('abort', () =>
    stop(ctx.cancellationDetails?.cancelRequested ? 'stop' : SHUTDOWN_ABORT),
  );
  const heartbeat = setInterval(() => ctx.heartbeat({ runId, line }), HEARTBEAT_INTERVAL_MS);
  const spent = resume ? Date.now() - resume.startedAt : 0;
  let timeLimit: NodeJS.Timeout | undefined;
  const startTimeLimit = () => {
    clearTimeout(timeLimit);
    timeLimit = setTimeout(() => stop('time_limit'), Math.max(0, step.maxSeconds * 1000 - spent));
  };
  if (!timeLimitAtSlot) startTimeLimit();
  let setupTimer: NodeJS.Timeout | undefined;
  let phase: SetupPhase = 'tools_lock';
  let setupError: string | null = null;
  const endSetup = () => clearTimeout(setupTimer);
  return {
    startTimeLimit,
    startSetup: (runnerName, limitSeconds) => {
      endSetup();
      setupTimer = setTimeout(() => {
        setupError = setupLimitError(runnerName, limitSeconds, phase);
        stop('setup_limit');
      }, limitSeconds * 1000);
    },
    setupPhase: (next) => {
      if (next === 'ready') endSetup();
      else phase = next;
    },
    endSetup,
    setupError: () => setupError,
    signal: abort.signal,
    stop,
    reason: () => reason,
    usage: () => usage,
    line: () => line,
    emit: (source, body) => {
      const replayed = resume !== undefined && body.streamLine !== undefined && body.streamLine <= resume.loggedLine;
      if (body.streamLine !== undefined) line = Math.max(line, body.streamLine);
      if (!replayed) events.emit(source, body);
      if (body.type === 'usage') {
        usage = body.usage;
        if (body.usage.costUsd > step.maxCostUsd) stop('cost_limit');
      }
    },
    stopTimeLimit: () => {
      clearTimeout(timeLimit);
      endSetup();
    },
    dispose: () => {
      clearInterval(heartbeat);
      clearTimeout(timeLimit);
      endSetup();
    },
  };
}

type AbortDecision =
  | { kind: 'cancel' }
  | { kind: 'shutdown' }
  | { kind: 'limit'; error: string }
  | { kind: 'setup'; error: string }
  | { kind: 'secret'; error: string }
  | { kind: 'infra'; error: string }
  | { kind: 'continue'; result: AgentResult };

export function decideAbort(
  reason: AbortReason | null,
  thrown: unknown,
  result: AgentResult | null,
  step: Pick<PipelineStep, 'maxSeconds' | 'maxCostUsd'>,
  setupError: string | null = null,
): AbortDecision {
  if (reason === 'stop') return { kind: 'cancel' };
  if (reason === 'shutdown') return { kind: 'shutdown' };
  if (reason === 'setup_limit' && setupError) return { kind: 'setup', error: setupError };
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
  r: {
    summary?: string;
    error?: string;
    findings?: Finding[];
    usage?: Usage;
    evidence?: string;
    neededRepos?: string[];
  },
) => Promise<void>;

export function makeFinish(
  store: { runs: Pick<Store['runs'], 'finishRun'> },
  runId: string,
  control: RunControl,
  durationMs: number,
  model: string | undefined,
): FinishRun {
  return async (state, outcome, r) => {
    const usage = r.usage ?? control.usage();
    await store.runs.finishRun(runId, {
      state,
      summary: r.summary,
      error: r.error,
      findings: r.findings ?? [],
      usage,
      durationMs,
      evidence: r.evidence,
      neededRepos: r.neededRepos,
      model,
    });
    control.emit('factory', { type: 'run.finished', outcome, durationMs, usage, error: r.error });
  };
}

function infraFailure(thrown: unknown): ApplicationFailure {
  if (thrown instanceof ApplicationFailure && thrown.nonRetryable) return thrown;
  return ApplicationFailure.create({
    message: errorMessage(thrown),
    type: INFRA_FAILURE,
    nonRetryable: true,
    cause: thrown instanceof Error ? thrown : undefined,
  });
}

export async function classifyAbort(
  step: PipelineStep,
  control: RunControl,
  thrown: unknown,
  result: AgentResult | null,
  finish: FinishRun,
  detach: (() => Promise<void>) | null = null,
): Promise<{ done: StepResult } | { result: AgentResult }> {
  const d = decideAbort(control.reason(), thrown, result, step, control.setupError());
  const failed = (error: string): { done: StepResult } => ({
    done: { step: step.name, outcome: 'failed', summary: error, findings: [], error },
  });
  switch (d.kind) {
    case 'cancel':
      await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
      throw new CancelledFailure('Stopped by a person.');
    case 'shutdown':
      if (detach) await detach();
      else await finish('interrupted', 'interrupted', { error: STOPPED_RUN_ERROR });
      throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
    case 'limit':
    case 'secret':
      await finish('failed', 'failed', { error: d.error });
      return failed(d.error);
    case 'setup':
      await finish('failed', 'failed', { error: d.error });
      throw ApplicationFailure.nonRetryable(d.error, SETUP_LIMIT_FAILURE);
    case 'infra':
      await finish('failed', 'failed', { error: d.error });
      throw infraFailure(thrown);
    case 'continue':
      return { result: d.result };
  }
}
