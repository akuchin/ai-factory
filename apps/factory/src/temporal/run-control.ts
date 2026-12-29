import type { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { branchFailure } from './branch-failure';
import {
  type Emit,
  type Finding,
  type PipelineStep,
  type RunOutcome,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { AgentResult } from '../agent/types';
import { BuildTimeLimitError } from '../runner/docker-image-build';
import { LOG_CONFLICT_ABORT, type SetupPhase, type SetupProgress, SHUTDOWN_ABORT } from '../runner/types';
import { STOPPED_RUN_ERROR } from '../db/runs';
import type { Store } from '../db/store';
import { RunLogConflictError } from '../db/run-logs';
import type { RunLog } from '../events/run-log-writer';
import { SecretError } from '../secrets';
import { errorMessage, log } from '../util';
import { INFRA_FAILURE, SETUP_LIMIT_FAILURE } from './failures';
import type { StepResult } from './step-types';
import { HEARTBEAT_INTERVAL_MS } from './heartbeat';

type AbortReason =
  'stop' | typeof SHUTDOWN_ABORT | 'time_limit' | 'cost_limit' | 'setup_limit' | typeof LOG_CONFLICT_ABORT;

const FLUSH_AFTER_ABORT_MS = 5000;
const LOG_CONFLICT_FAILURE = 'RunLogConflict';

const logConflict = () =>
  ApplicationFailure.retryable('A different attempt writes the log of the run.', LOG_CONFLICT_FAILURE);

function limitAfterAbort(signal: AbortSignal, totalMs: number) {
  let leftMs = totalMs;
  return async (work: Promise<void>): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    let since: number | null = null;
    let arm = () => {};
    const limit = new Promise<never>((_, reject) => {
      arm = () => {
        since = Date.now();
        const late = new Error(`The database did not take the log in ${totalMs / 1000} s.`);
        timer = setTimeout(() => reject(late), leftMs);
      };
    });
    if (signal.aborted) arm();
    else signal.addEventListener('abort', arm, { once: true });
    try {
      await Promise.race([work, limit]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', arm);
      if (since !== null) leftMs = Math.max(0, leftMs - (Date.now() - since));
    }
  };
}

const PHASE_TEXT: Record<SetupPhase, string> = {
  tools_lock: 'the lock of the tools',
  image_build: 'the build of the image',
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
  heartbeatDetails(): { runId: string; line: number; pausedMs: number };
  emit: Emit;
  saveLog(): Promise<void>;
  waitForLog(): Promise<void> | null;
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
  pausedMs?: number;
}

function countdown() {
  let timer: NodeJS.Timeout | undefined;
  let pending: { onEnd: () => void; leftMs: number; armedAt: number | null } | null = null;
  let paused = false;
  const arm = () => {
    if (!pending) return;
    pending.armedAt = Date.now();
    timer = setTimeout(pending.onEnd, pending.leftMs);
  };
  return {
    start(ms: number, onEnd: () => void) {
      clearTimeout(timer);
      pending = { onEnd, leftMs: Math.max(0, ms), armedAt: null };
      if (!paused) arm();
    },
    pause() {
      if (paused) return;
      paused = true;
      clearTimeout(timer);
      if (pending && pending.armedAt !== null)
        pending.leftMs = Math.max(0, pending.leftMs - (Date.now() - pending.armedAt));
    },
    resume() {
      if (!paused) return;
      paused = false;
      arm();
    },
    stop() {
      clearTimeout(timer);
      pending = null;
    },
  };
}

export function startControl(
  ctx: Context,
  step: Pick<PipelineStep, 'maxSeconds' | 'maxCostUsd'>,
  events: RunLog,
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
  events.onConflict?.(() => stop(LOG_CONFLICT_ABORT));
  const aborted = new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve()));
  const limited = limitAfterAbort(ctx.cancellationSignal, FLUSH_AFTER_ABORT_MS);
  const saveLog = async () => {
    try {
      await limited(events.flush());
    } catch (err) {
      if (err instanceof RunLogConflictError) {
        stop(LOG_CONFLICT_ABORT);
        throw logConflict();
      }
      log('run', `run ${runId}: cannot save the log: ${errorMessage(err)}`);
    }
  };
  let pausedBefore = resume?.pausedMs ?? 0;
  let pausedAt: number | null = null;
  const pausedMs = () => pausedBefore + (pausedAt === null ? 0 : Date.now() - pausedAt);
  const heartbeatDetails = () => ({ runId, line, pausedMs: pausedMs() });
  const heartbeat = setInterval(() => ctx.heartbeat(heartbeatDetails()), HEARTBEAT_INTERVAL_MS);
  const spent = resume ? Date.now() - resume.startedAt - pausedBefore : 0;
  const timeLimit = countdown();
  const startTimeLimit = () => timeLimit.start(step.maxSeconds * 1000 - spent, () => stop('time_limit'));
  if (!timeLimitAtSlot) startTimeLimit();
  const setupLimit = countdown();
  let phase: SetupPhase = 'tools_lock';
  let setupError: string | null = null;
  const pause = () => {
    pausedAt ??= Date.now();
    timeLimit.pause();
    setupLimit.pause();
  };
  const unpause = () => {
    pausedBefore = pausedMs();
    pausedAt = null;
    timeLimit.resume();
    setupLimit.resume();
  };
  const endSetup = () => setupLimit.stop();
  return {
    saveLog,
    waitForLog: () => {
      const wait = abort.signal.aborted ? null : events.waitForLog();
      return wait && Promise.race([wait, aborted]);
    },
    startTimeLimit,
    startSetup: (runnerName, limitSeconds) =>
      setupLimit.start(limitSeconds * 1000, () => {
        setupError = setupLimitError(runnerName, limitSeconds, phase);
        stop('setup_limit');
      }),
    setupPhase: (next) => {
      if (next === 'image_build') pause();
      else unpause();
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
    heartbeatDetails,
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
      timeLimit.stop();
      endSetup();
    },
    dispose: () => {
      clearInterval(heartbeat);
      timeLimit.stop();
      endSetup();
    },
  };
}

type AbortDecision =
  | { kind: 'cancel' }
  | { kind: 'log_conflict' }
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
  if (reason === LOG_CONFLICT_ABORT) return { kind: 'log_conflict' };
  if (reason === 'stop') return { kind: 'cancel' };
  if (reason === 'shutdown') return { kind: 'shutdown' };
  if (reason === 'setup_limit' && setupError) return { kind: 'setup', error: setupError };
  if (!reason && thrown instanceof BuildTimeLimitError) return { kind: 'setup', error: thrown.message };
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
    await control.saveLog();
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
    await control.saveLog().catch((err) => log('run', `run ${runId}: ${errorMessage(err)}`));
  };
}

function infraFailure(error: unknown): ApplicationFailure {
  const thrown = branchFailure(error);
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
    case 'log_conflict':
      throw logConflict();
    case 'cancel':
      await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
      throw new CancelledFailure('Stopped by a person.');
    case 'shutdown':
      if (detach) {
        await control.saveLog();
        await detach();
      } else await finish('interrupted', 'interrupted', { error: STOPPED_RUN_ERROR });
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
