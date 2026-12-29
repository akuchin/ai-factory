import {
  ActivityCancellationType,
  ApplicationFailure,
  CancellationScope,
  condition,
  isCancellation,
  patched,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import {
  type ApprovalUser,
  type Finding,
  MAX_IMAGE_BUILD_MINUTES,
  MAX_SETUP_MINUTES,
  type Pipeline,
  type PipelineCheck,
  type ResolvedPipeline,
  type ResolvedStep,
  resolvePipeline,
  type TaskState,
} from '@ai-factory/shared';
import {
  approveSpecSignal,
  cancelSignal,
  prEventSignal,
  requestChangesSignal,
  fixChecksSignal,
  resolveConflictSignal,
  retrySignal,
  stopSignal,
} from '../signals';
import type { PrEvent } from '../../domain/pr';
import { errorText } from '../error-text';
import { INFRA_FAILURE, SETUP_LIMIT_FAILURE } from '../failures';
import { HEARTBEAT_TIMEOUT } from '../heartbeat';
import type { Activities, SpecMode, StepInput, StepResult } from '../activities';
import type { CodeStepResult, PlanStepResult, SpecStepResult, TriageStepResult } from '../step-types';
import { baseInput, codeInput, planInput, readCode, readPlan, readSpec, readTriage, specInput } from '../step-roles';
import { act, NEEDS_REPOS_PATCH, RETRY_SCRIPTS_PATCH, ROUND_SCRIPTS_PATCH, WAITED_PR_EVENTS } from './options';

export class TaskCancelled extends Error {}

export type StepExtras = {
  specMode?: SpecMode;
  instruction?: string | null;
  check?: PipelineCheck | null;
  prReview?: boolean;
  mergeBase?: boolean;
  findings?: Finding[];
  scriptsNote?: string | null;
};

export function agentTimeoutSeconds(step: ResolvedStep, check: Pipeline['check']): number {
  const checkSeconds = step.role === 'code' && check ? check.maxSeconds : 0;
  return step.maxSeconds + checkSeconds + MAX_IMAGE_BUILD_MINUTES * 60 + 600;
}

function agentProxy(step: ResolvedStep, check: Pipeline['check']) {
  return proxyActivities<Activities>({
    // why: The agent stops itself at maxSeconds. This timeout is the last guard.
    startToCloseTimeout: `${agentTimeoutSeconds(step, check)} seconds`,
    // why: A lost worker shows as a missing heartbeat. Temporal then starts the step again.
    heartbeatTimeout: HEARTBEAT_TIMEOUT,
    // why: The workflow waits until the run reports that it stopped. The log then ends correctly.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    // why: These retries are for a lost worker and a restart. The workflow repeats a run after an infrastructure error.
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 10 },
  }).runAgentStep;
}

const retried =
  <Input, Output>(w: Runtime, call: (input: Input) => Promise<Output>, { setupRetry = true } = {}) =>
  (input: Input) =>
    withRunRetry(w, () => call(input), setupRetry);

const agentStep = (w: Runtime, step: ResolvedStep, check: Pipeline['check']) => retried(w, agentProxy(step, check));

export const syncTimeout = (prepare: Pipeline['prepare'], check: Pipeline['check']) =>
  // why: The workflow cannot read the setup limit of the runner or the build limit, so it keeps space for the largest ones.
  ((prepare?.maxSeconds ?? 0) + (check?.maxSeconds ?? 0) + (MAX_SETUP_MINUTES + MAX_IMAGE_BUILD_MINUTES) * 60 + 600) *
  1000;

function syncActivities(prepare: Pipeline['prepare'], check: Pipeline['check']) {
  return proxyActivities<Activities>({
    startToCloseTimeout: syncTimeout(prepare, check),
    heartbeatTimeout: HEARTBEAT_TIMEOUT,
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 10 },
  });
}

export const syncActivity = (w: Runtime, prepare: Pipeline['prepare'], check: Pipeline['check']) =>
  retried(w, syncActivities(prepare, check).syncTaskBranch);

export const baselineActivityOnce = (w: Runtime, prepare: Pipeline['prepare'], check: Pipeline['check']) =>
  retried(w, syncActivities(prepare, check).runBaselineCheck, { setupRetry: false });

export const baselineActivity = (w: Runtime, prepare: Pipeline['prepare'], check: Pipeline['check']) =>
  retried(w, syncActivities(prepare, check).runBaselineCheck);

const DAY_MS = 24 * 60 * 60 * 1000;

export const earlyBaselineActivity = (w: Runtime, prepare: Pipeline['prepare'], check: Pipeline['check']) => {
  const { runBaselineCheck } = proxyActivities<Activities>({
    // why: The activity also waits for the slot of the spec run and for its own slot.
    startToCloseTimeout: syncTimeout(prepare, check) + DAY_MS,
    heartbeatTimeout: HEARTBEAT_TIMEOUT,
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 3 },
  });
  return retried(w, runBaselineCheck, { setupRetry: false });
};

export const syncEpicActivity = (w: Runtime, prepare: Pipeline['prepare'], check: Pipeline['check']) =>
  retried(w, syncActivities(prepare, check).syncEpic);

function inputFor(c: Parameters<typeof baseInput>[0], extras: StepExtras): StepInput {
  switch (c.step.role) {
    case 'spec':
      return specInput(c, extras.specMode ?? 'new');
    case 'plan':
      return planInput(c, extras.specMode ?? 'new', extras.instruction);
    case 'code':
      return codeInput(c, {
        findings: extras.findings ?? [],
        instruction: extras.instruction ?? null,
        check: extras.check ?? null,
        prReview: extras.prReview ?? false,
        mergeBase: extras.mergeBase ?? false,
        scriptsNote: extras.scriptsNote ?? null,
      });
    default:
      return baseInput(c);
  }
}

export function createRuntime(taskId: number) {
  const rt = {
    stopRequested: false,
    retryRequested: false,
    cancelRequested: false,
    approved: null as number | null,
    approvedUser: null as ApprovalUser | null,
    approvedRepos: null as string[] | null,
    reviewVersion: null as number | null,
    changesRequested: false,
    running: null as CancellationScope | null,
    early: null as { scope: CancellationScope; done: Promise<void> } | null,
    current: { state: 'queued', step: null, round: 0 } as { state: TaskState; step: string | null; round: number },
    round: 0,
    prRound: 0,
    lastReviewId: 0,
    prEvent: null as PrEvent | null,
    conflictRequest: null as 'person' | 'poller' | null,
    checks: null as Extract<PrEvent, { kind: 'checks' }> | null,
    ciRounds: 0,
    fixChecksRequest: false,
  };

  setHandler(stopSignal, () => {
    rt.stopRequested = true;
    rt.running?.cancel();
    rt.early?.scope.cancel();
  });
  setHandler(retrySignal, () => {
    rt.retryRequested = true;
  });
  setHandler(cancelSignal, () => {
    rt.cancelRequested = true;
    rt.running?.cancel();
    rt.early?.scope.cancel();
  });
  setHandler(approveSpecSignal, ({ version, user, repos }) => {
    // why: The workflow ignores an approval of another version, for example from a page that was open during a revision.
    if (rt.current.state === 'spec_review' && version === rt.reviewVersion) {
      rt.approved = version;
      rt.approvedUser = user ?? null;
      rt.approvedRepos = repos ?? null;
    }
  });
  setHandler(requestChangesSignal, () => {
    if (rt.current.state === 'spec_review') rt.changesRequested = true;
  });
  setHandler(prEventSignal, (e) => {
    if (!WAITED_PR_EVENTS[rt.current.state]?.includes(e.kind)) return;
    if (e.kind === 'checks') {
      rt.checks = e;
      return;
    }
    if (e.kind !== 'review') {
      rt.prEvent = e;
      return;
    }
    // why: A merge or a close that came first wins. Two reviews before the next poll go to one PR round.
    const fresh = e.reviewIds.filter((id) => id > rt.lastReviewId);
    const pending = rt.prEvent?.kind === 'review' ? rt.prEvent.reviewIds : [];
    if (fresh.length && (rt.prEvent === null || rt.prEvent.kind === 'review')) {
      rt.prEvent = { kind: 'review', reviewIds: [...new Set([...pending, ...fresh])] };
    }
  });
  setHandler(fixChecksSignal, () => {
    if (rt.current.state === 'pr_ready') rt.fixChecksRequest = true;
  });
  setHandler(resolveConflictSignal, ({ source }) => {
    if (rt.current.state !== 'pr_ready') return;
    // why: A later poller request must not hide the click of a person.
    if (rt.conflictRequest !== 'person') rt.conflictRequest = source;
  });

  return { taskId, rt };
}

export type Runtime = ReturnType<typeof createRuntime>;

export async function setState(
  w: Runtime,
  state: TaskState,
  step: string | null,
  extra: { note?: string; error?: string } = {},
) {
  const { rt, taskId } = w;
  rt.current = { state, step, round: rt.round };
  await act.recordState({ taskId, state, step, round: rt.round, ...extra });
}

export async function waitFor(w: Runtime, fn: () => boolean, timeoutMs?: number): Promise<boolean> {
  const { rt } = w;
  const done =
    timeoutMs === undefined
      ? await condition(() => rt.cancelRequested || fn()).then(() => true)
      : await condition(() => rt.cancelRequested || fn(), timeoutMs);
  if (rt.cancelRequested) throw new TaskCancelled();
  return done;
}

export const takePrEvent = (w: Runtime) => w.rt.prEvent;

export async function waitRetry(w: Runtime): Promise<void> {
  for (;;) {
    await waitFor(w, () => w.rt.retryRequested);
    w.rt.retryRequested = false;
    w.rt.stopRequested = false;
    if (!patched(RETRY_SCRIPTS_PATCH)) return;
    const refreshed = await act.refreshScripts({ taskId: w.taskId, when: 'retry' });
    if (refreshed.ok) return;
    await setState(w, 'failed', w.rt.current.step, { error: refreshed.error });
  }
}

export async function refreshRoundScripts(w: Runtime): Promise<{ note: string | null; changed: boolean }> {
  if (!patched(ROUND_SCRIPTS_PATCH)) return { note: null, changed: false };
  let refreshed: Awaited<ReturnType<typeof act.refreshScripts>>;
  try {
    refreshed = await act.refreshScripts({ taskId: w.taskId, when: 'round' });
  } catch (err) {
    if (w.rt.cancelRequested || isCancellation(err)) throw new TaskCancelled();
    return {
      note: `The new round cannot read the check and prepare scripts, so it uses the earlier scripts: ${errorText(err)}`,
      changed: false,
    };
  }
  if (!refreshed.ok) return { note: refreshed.error, changed: false };
  return { note: null, changed: refreshed.changed === true };
}

export async function failUntilRetry(w: Runtime, stage: string, error: string): Promise<void> {
  await setState(w, 'failed', stage, { error });
  await waitRetry(w);
}

const INFRA_PAUSES_MS = [10_000, 60_000];

const failureType = (err: unknown): string | null | undefined => {
  const cause = err instanceof Error ? err.cause : undefined;
  return cause instanceof ApplicationFailure ? cause.type : undefined;
};

async function withRunRetry<T>(w: Runtime, call: () => Promise<T>, setupRetry: boolean): Promise<T> {
  const interrupted = () => w.rt.stopRequested || w.rt.cancelRequested;
  let setupRetries = setupRetry ? 1 : 0;
  let infraErrors = 0;
  for (;;) {
    try {
      return await call();
    } catch (err) {
      if (interrupted()) throw err;
      const type = failureType(err);
      if (type === SETUP_LIMIT_FAILURE && setupRetries > 0) {
        setupRetries--;
        continue;
      }
      const pause = type === INFRA_FAILURE ? INFRA_PAUSES_MS[infraErrors++] : undefined;
      if (pause === undefined || (await condition(interrupted, pause))) throw err;
    }
  }
}

type SettledSteps =
  { kind: 'results'; results: StepResult[] } | { kind: 'stopped' } | { kind: 'failed'; error: string };

const isAccepted = (r: StepResult, steps: ResolvedStep[], first: ResolvedStep) =>
  r.outcome === 'succeeded' || (r.outcome === 'blocked' && steps.length === 1 && first.role === 'code');

async function runSteps(w: Runtime, list: ResolvedStep[], extras: StepExtras): Promise<SettledSteps> {
  const { rt, taskId } = w;
  const scope = new CancellationScope();
  rt.running = scope;
  const settled = await scope.run(() =>
    Promise.allSettled(
      list.map((s) =>
        agentStep(
          w,
          s,
          extras.check ?? null,
        )(inputFor({ taskId, step: s, round: rt.round, prRound: rt.prRound }, extras)),
      ),
    ),
  );
  rt.running = null;
  if (rt.cancelRequested) throw new TaskCancelled();
  const errors = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  const firstError = errors[0];
  if (rt.stopRequested || errors.some((e) => isCancellation(e.reason))) return { kind: 'stopped' };
  if (firstError)
    return {
      kind: 'failed',
      error: `Infrastructure error: ${errorText(firstError.reason)}`,
    };
  return {
    kind: 'results',
    results: settled
      .filter((r): r is PromiseFulfilledResult<StepResult> => r.status === 'fulfilled')
      .map((r) => r.value),
  };
}

export async function phase(w: Runtime, steps: ResolvedStep[], extras: StepExtras = {}): Promise<StepResult[]> {
  const { rt, taskId } = w;
  const first = steps[0];
  if (!first) throw new Error('A phase needs at least one step.');
  const stepName = steps.map((s) => s.name).join('+');
  for (;;) {
    if (rt.cancelRequested) throw new TaskCancelled();
    if (rt.stopRequested) {
      await setState(w, 'stopped', stepName, { error: 'Stopped by a person.' });
    } else {
      await setState(w, first.state, stepName);
      // why: A signal during setState finds no running scope. Check the flags before the agent starts.
      if (rt.cancelRequested) throw new TaskCancelled();
      if (rt.stopRequested) continue;
      let outcome = await runSteps(w, steps, extras);
      const restarted = new Set<string>();
      for (;;) {
        if (outcome.kind !== 'results') break;
        const asks = outcome.results.filter((r) => r.outcome === 'needs_repos');
        if (!asks.length || !patched(NEEDS_REPOS_PATCH)) break;
        const again = asks.find((r) => restarted.has(r.step));
        if (!again) {
          const repos = [...new Set(asks.flatMap((r) => r.neededRepos ?? []))];
          await guarded(w, stepName, () => act.addTaskWithRepos({ taskId, repos }));
        }
        const other = outcome.results.find((r) => !isAccepted(r, steps, first) && r.outcome !== 'needs_repos');
        if (other) {
          outcome = {
            kind: 'failed',
            error: `${other.step}: ${other.error ?? other.summary}`,
          };
          break;
        }
        if (again) {
          const paths = (again.neededRepos ?? []).join(', ');
          outcome = {
            kind: 'failed',
            error: `${again.step}: the agent asked again for repositories (${paths}) after a restart. Only one restart is permitted for each run.`,
          };
          break;
        }
        for (const a of asks) restarted.add(a.step);
        const previous: StepResult[] = outcome.results;
        const rerun = await runSteps(
          w,
          steps.filter((s) => asks.some((a) => a.step === s.name)),
          extras,
        );
        outcome =
          rerun.kind === 'results'
            ? {
                kind: 'results',
                results: previous.map((p) => rerun.results.find((n) => n.step === p.step) ?? p),
              }
            : rerun;
      }
      if (outcome.kind === 'stopped') {
        await setState(w, 'stopped', stepName, {
          error: 'Stopped by a person.',
        });
      } else if (outcome.kind === 'failed') {
        await setState(w, 'failed', stepName, { error: outcome.error });
      } else {
        const failed = outcome.results.find((r) => !isAccepted(r, steps, first));
        if (!failed) return outcome.results;
        await setState(w, 'failed', stepName, {
          error: `${failed.step}: ${failed.error ?? failed.summary}`,
        });
      }
    }
    await waitRetry(w);
  }
}

async function runOne(w: Runtime, step: ResolvedStep, extras: StepExtras = {}): Promise<StepResult> {
  const [r] = await phase(w, [step], extras);
  if (!r) throw new Error(`The step ${step.name} returned no result.`);
  return r;
}

export const runSpec = async (w: Runtime, step: ResolvedStep, mode: SpecMode, instruction: string | null = null) =>
  readSpec((await runOne(w, step, { specMode: mode, instruction })) as SpecStepResult);
export const runPlan = async (w: Runtime, step: ResolvedStep, mode: SpecMode) =>
  readPlan((await runOne(w, step, { specMode: mode })) as PlanStepResult);
export const runCode = async (w: Runtime, step: ResolvedStep, extras: StepExtras) =>
  readCode((await runOne(w, step, extras)) as CodeStepResult);
export const runTriage = async (w: Runtime, step: ResolvedStep) =>
  readTriage((await runOne(w, step)) as TriageStepResult);

export async function guarded<T>(w: Runtime, stepName: string, fn: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (w.rt.cancelRequested) throw new TaskCancelled();
      await setState(w, 'failed', stepName, { error: errorText(err) });
      await waitRetry(w);
    }
  }
}

export async function loadTaskPipeline(w: Runtime): Promise<ResolvedPipeline> {
  for (;;) {
    const loaded = await act.loadPipeline({ taskId: w.taskId });
    if (loaded.ok) return resolvePipeline(loaded.pipeline);
    await setState(w, 'failed', 'pipeline', { error: loaded.error });
    await waitRetry(w);
  }
}

export async function cancelled(w: Runtime): Promise<void> {
  await CancellationScope.nonCancellable(() =>
    setState(w, 'cancelled', w.rt.current.step, { note: 'Cancelled by a person.' }),
  );
}
