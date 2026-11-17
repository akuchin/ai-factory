/**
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
  patched,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import {
  DEFAULT_MAX_PR_ROUNDS,
  DEFAULT_PR_CLOSED_DAYS,
  DEFAULT_QUESTION_TIMEOUT_MINUTES,
  defaultTriageStep,
  type Finding,
  type Pipeline,
  type PipelineStep,
  type PrRoute,
  type PrRouteOverride,
  type SpecApprovalKind,
  type SpecProblemAction,
  type TaskState,
} from '@ai-factory/shared';
import { errorText } from './error-text';
import type { Activities, SpecMode, StepInput, StepResult } from './activities';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const cancelSignal = defineSignal('cancel');
/** The version is the one that the person saw. The factory refuses an old version. */
export const approveSpecSignal = defineSignal<[{ version: number }]>('approveSpec');
export const requestChangesSignal = defineSignal('requestChanges');
export const resolveProblemSignal =
  defineSignal<[{ action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null }]>('resolveProblem');
export const stateQuery = defineQuery<{ state: TaskState; step: string | null; round: number }>('state');

/** The poller sends what it sees on GitHub. The workflow takes only the events that it waits for. */
export type PrEvent =
  | { kind: 'merged' }
  | { kind: 'closed' }
  | { kind: 'reopened' }
  | { kind: 'review'; reviewIds: number[] };
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');

const WAITED_PR_EVENTS: Partial<Record<TaskState, PrEvent['kind'][]>> = {
  pr_ready: ['merged', 'closed', 'review'],
  pr_closed: ['merged', 'reopened'],
};

export interface TaskWorkflowInput {
  taskId: number;
}

export interface TaskWorkflowResult {
  draft: boolean;
  rounds: number;
  openFindings: number;
  cancelled?: boolean;
  merged?: boolean;
  prRounds?: number;
}

const {
  recordState,
  openPullRequest,
  loadPipeline,
  commitSpec,
  recordDecision,
  acceptRecommended,
  startPrRound,
  answerPrRound,
} = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 20 },
});

/**
 * A workflow that was in a PR round at the deploy of the triage replays its history with no triage step.
 * Its round keeps the route of that time: a fix round in the code.
 */
const TRIAGE_PATCH = 'pr-triage';

function agentStep(step: PipelineStep, check: Pipeline['check']) {
  const checkSeconds = step.role === 'code' && check ? check.maxSeconds : 0;
  return proxyActivities<Activities>({
    // The agent stops itself at maxSeconds. This timeout is the last guard.
    startToCloseTimeout: `${step.maxSeconds + checkSeconds + 600} seconds`,
    // A lost worker shows as a missing heartbeat. Temporal then starts the step again.
    heartbeatTimeout: '15 seconds',
    // The workflow waits until the run reports that it stopped. The log then ends correctly.
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    // Retries are only for infrastructure errors. An agent failure is a result, not an error.
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 10 },
  }).runAgentStep;
}

class TaskCancelled extends Error {}

type StepExtras = Pick<StepInput, 'specMode' | 'instruction' | 'check' | 'prReview'> & { findings?: Finding[] };

export async function taskWorkflow(input: TaskWorkflowInput): Promise<TaskWorkflowResult> {
  const { taskId } = input;
  let stopRequested = false;
  let retryRequested = false;
  let cancelRequested = false;
  let approved: number | null = null;
  let reviewVersion: number | null = null;
  let changesRequested = false;
  let decision: { action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null } | null = null;
  let running: CancellationScope | null = null;
  let current: { state: TaskState; step: string | null; round: number } = { state: 'queued', step: null, round: 0 };
  let round = 0;
  let prRound = 0;
  let lastReviewId = 0;
  let prEvent: PrEvent | null = null;

  setHandler(stopSignal, () => {
    stopRequested = true;
    running?.cancel();
  });
  setHandler(retrySignal, () => {
    retryRequested = true;
  });
  setHandler(cancelSignal, () => {
    cancelRequested = true;
    running?.cancel();
  });
  setHandler(approveSpecSignal, ({ version }) => {
    // The workflow ignores an approval of another version, for example from a page that was open during a revision.
    if (current.state === 'spec_review' && version === reviewVersion) approved = version;
  });
  setHandler(requestChangesSignal, () => {
    if (current.state === 'spec_review') changesRequested = true;
  });
  setHandler(resolveProblemSignal, (d) => {
    if (current.state === 'needs_spec_change') decision = d;
  });
  setHandler(prEventSignal, (e) => {
    if (!WAITED_PR_EVENTS[current.state]?.includes(e.kind)) return;
    if (e.kind !== 'review') {
      prEvent = e;
      return;
    }
    // A merge or a close that came first wins. Two reviews before the next poll go to one PR round.
    const fresh = e.reviewIds.filter((id) => id > lastReviewId);
    const pending = prEvent?.kind === 'review' ? prEvent.reviewIds : [];
    if (fresh.length && (prEvent === null || prEvent.kind === 'review')) {
      prEvent = { kind: 'review', reviewIds: [...new Set([...pending, ...fresh])] };
    }
  });
  setHandler(stateQuery, () => current);

  async function setState(state: TaskState, step: string | null, extra: { note?: string; error?: string } = {}) {
    current = { state, step, round };
    await recordState({ taskId, state, step, round, ...extra });
  }

  /** Returns false after the timeout. */
  async function waitFor(fn: () => boolean, timeoutMs?: number): Promise<boolean> {
    const done =
      timeoutMs === undefined
        ? await condition(() => cancelRequested || fn()).then(() => true)
        : await condition(() => cancelRequested || fn(), timeoutMs);
    if (cancelRequested) throw new TaskCancelled();
    return done;
  }

  // TypeScript narrows `decision` to null in the workflow body: the signal handler sets it.
  const takeDecision = () => decision;
  const takePrEvent = () => prEvent;

  async function waitRetry(): Promise<void> {
    await waitFor(() => retryRequested);
    retryRequested = false;
    stopRequested = false;
  }

  /** A code run with the outcome "blocked" is a result, not a failure. */
  async function phase(steps: PipelineStep[], extras: StepExtras = {}): Promise<StepResult[]> {
    const first = steps[0];
    if (!first) throw new Error('A phase needs at least one step.');
    const stepName = steps.map((s) => s.name).join('+');
    for (;;) {
      if (cancelRequested) throw new TaskCancelled();
      if (stopRequested) {
        await setState('stopped', stepName, { error: 'Stopped by a person.' });
      } else {
        await setState(first.state, stepName);
        // A signal during setState finds no running scope. Check the flags before the agent starts.
        if (cancelRequested) throw new TaskCancelled();
        if (stopRequested) continue;
        const scope = new CancellationScope();
        running = scope;
        const settled = await scope.run(() =>
          Promise.allSettled(
            steps.map((s) =>
              agentStep(
                s,
                extras.check ?? null,
              )({
                taskId,
                step: s,
                round,
                ...(prRound ? { prRound } : {}),
                findings: s.role === 'code' ? (extras.findings ?? []) : [],
                ...(s.role === 'spec' ? { specMode: extras.specMode ?? 'new' } : {}),
                ...(s.role === 'code' ? { instruction: extras.instruction ?? null, check: extras.check ?? null } : {}),
                ...(s.role === 'code' && extras.prReview ? { prReview: true } : {}),
              }),
            ),
          ),
        );
        running = null;
        if (cancelRequested) throw new TaskCancelled();

        const errors = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        const firstError = errors[0];
        const results = settled
          .filter((r): r is PromiseFulfilledResult<StepResult> => r.status === 'fulfilled')
          .map((r) => r.value);

        if (stopRequested || errors.some((e) => isCancellation(e.reason))) {
          await setState('stopped', stepName, { error: 'Stopped by a person.' });
        } else if (firstError) {
          await setState('failed', stepName, { error: `Infrastructure error: ${errorText(firstError.reason)}` });
        } else {
          const failed = results.find(
            (r) =>
              !(r.outcome === 'succeeded' || (r.outcome === 'blocked' && steps.length === 1 && first.role === 'code')),
          );
          if (!failed) return results;
          await setState('failed', stepName, { error: `${failed.step}: ${failed.error ?? failed.summary}` });
        }
      }
      await waitRetry();
    }
  }

  async function runOne(step: PipelineStep, extras: StepExtras = {}): Promise<StepResult> {
    const [r] = await phase([step], extras);
    if (!r) throw new Error(`The step ${step.name} returned no result.`);
    return r;
  }

  async function guarded<T>(stepName: string, fn: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        if (cancelRequested) throw new TaskCancelled();
        await setState('failed', stepName, { error: errorText(err) });
        await waitRetry();
      }
    }
  }

  async function specStage(
    pipeline: Pipeline,
    firstMode: SpecMode,
  ): Promise<{ version: number; by: SpecApprovalKind }> {
    let mode = firstMode;
    let autoFix = false;
    for (;;) {
      const r = await runOne(pipeline.spec, { specMode: mode });
      const version = r.specVersion ?? 0;
      // A Mermaid error starts one more run automatically, one time for each version that a person did not see.
      if ((r.mermaidErrors ?? 0) > 0 && !autoFix) {
        autoFix = true;
        mode = 'revise';
        continue;
      }
      autoFix = false;
      if (pipeline.specApproval === 'auto') return { version, by: 'auto' };
      const questionsMode = pipeline.specApproval === 'questions';
      // A version with a Mermaid error after the automatic run waits for a person.
      const clean = (r.mermaidErrors ?? 0) === 0;
      if (questionsMode && clean && r.openQuestions === 0) return { version, by: 'no_questions' };

      approved = null;
      changesRequested = false;
      reviewVersion = version;
      const questions = r.openQuestions ?? 0;
      const timeoutMinutes = pipeline.questionTimeoutMinutes ?? DEFAULT_QUESTION_TIMEOUT_MINUTES;
      const timed = questionsMode && clean && questions > 0 && timeoutMinutes > 0;
      await setState('spec_review', 'spec', {
        note: timed
          ? `Spec v${version} has ${questions} open questions. ` +
            `With no answer in ${formatMinutes(timeoutMinutes)} and no open comments, ` +
            'the factory takes the recommended options.'
          : `Spec v${version} waits for a review.`,
      });
      const reviewed = () => approved !== null || changesRequested;
      if (timed && !(await waitFor(reviewed, timeoutMinutes * 60_000))) {
        const { accepted } = await acceptRecommended({ taskId, version });
        if (accepted) return { version, by: 'timeout' };
        await waitFor(reviewed);
      } else if (!timed) {
        await waitFor(reviewed);
      }
      if (approved !== null) return { version: approved, by: 'person' };
      mode = 'revise';
    }
  }

  /** The override "spec" needs no triage: the spec agent reads all remarks. */
  async function triagePrRound(pipeline: Pipeline, override: PrRouteOverride | null | undefined): Promise<PrRoute> {
    if (!patched(TRIAGE_PATCH)) return 'code';
    if (override === 'spec') return 'spec';
    // A task from before the triage has no triage step in its pipeline.
    const r = await runOne(pipeline.triage ?? defaultTriageStep(pipeline.code.agent));
    return r.prRoute ?? 'code';
  }

  /** A push over the commits of a person waits for "Retry" (overwrite) or "Cancel". */
  async function publishPr(draft: boolean, findings: Finding[]) {
    let overwrite = false;
    for (;;) {
      const pr = await guarded('pr', () => openPullRequest({ taskId, draft, findings, prRound, overwrite }));
      if (!pr.conflict) return pr;
      await setState('failed', 'pr', { error: pr.conflict });
      await waitRetry();
      overwrite = true;
    }
  }

  /**
   * The task waits for the merge, the close, or a "Request changes" review of the PR.
   * After a close with no merge, it waits prClosedDays for a reopen.
   * `first`: the PR step found the PR merged or closed during a PR round.
   */
  async function followPr(
    pipeline: Pipeline,
    note: string,
    first: PrEvent | null,
  ): Promise<{ end: 'merged' | 'closed' } | { reviewIds: number[] }> {
    let e = first;
    prEvent = null;
    if (!e) await setState('pr_ready', null, { note });
    for (;;) {
      if (!e) {
        await waitFor(() => prEvent !== null);
        e = takePrEvent();
        prEvent = null;
        continue;
      }
      if (e.kind === 'review') return { reviewIds: e.reviewIds };
      if (e.kind === 'merged') {
        await setState('merged', null, { note: 'The PR is merged.' });
        return { end: 'merged' };
      }
      const days = pipeline.prClosedDays ?? DEFAULT_PR_CLOSED_DAYS;
      await setState('pr_closed', null, {
        note: `The PR is closed with no merge. To continue, reopen it in ${days} days and select "Request changes".`,
      });
      if (!(await waitFor(() => prEvent !== null, days * 24 * 3600_000))) {
        await setState('pr_closed', null, { note: `The PR is closed with no merge. No reopen in ${days} days.` });
        return { end: 'closed' };
      }
      e = takePrEvent();
      prEvent = null;
      if (e?.kind === 'reopened') {
        e = null;
        await setState('pr_ready', null, { note: 'The PR is open again.' });
      }
    }
  }

  try {
    await setState('queued', null);

    let pipeline: Pipeline;
    for (;;) {
      const loaded = await loadPipeline({ taskId });
      if (loaded.ok) {
        pipeline = loaded.pipeline;
        break;
      }
      await setState('failed', 'pipeline', { error: loaded.error });
      await waitRetry();
    }

    let specMode: SpecMode = 'new';
    let specChanges = 0;
    let instruction: string | null = null;
    let needSpec = true;
    // The first code run of a PR round gets the review. It keeps it after "Continue" on a blocked run.
    let reviewPending = false;
    for (;;) {
      if (needSpec) {
        const { version, by } = await specStage(pipeline, specMode);
        await guarded('spec', () => commitSpec({ taskId, version, by }));
      }
      round = 0;

      let findings: Finding[] = [];
      let allFindings: Finding[] = [];
      let draft = false;
      let changeSpec = false;
      for (;;) {
        const code = await runOne(pipeline.code, {
          findings,
          instruction,
          check: pipeline.check,
          prReview: reviewPending,
        });
        if (code.outcome === 'blocked') {
          decision = null;
          await setState('needs_spec_change', 'code', {
            note:
              specChanges >= pipeline.maxSpecChanges
                ? `The spec changed ${specChanges} times. Only "Continue" or "Cancel" is possible.`
                : 'The agent found a blocking problem in the spec.',
          });
          await waitFor(
            () => decision !== null && (decision.action === 'continue' || specChanges < pipeline.maxSpecChanges),
          );
          const d = takeDecision();
          if (!d) throw new Error('The spec problem was resolved with no decision.');
          if (d.action === 'change_spec') specChanges++;
          await recordDecision({ taskId, action: d.action, instruction: d.instruction, specChanges });
          if (d.action === 'change_spec') {
            changeSpec = true;
            break;
          }
          instruction = [instruction, d.instruction].filter(Boolean).join('\n\n') || null;
          continue;
        }
        reviewPending = false;

        // The factory findings (the check and protected files) come before review and QA.
        const gate = code.findings.filter((f) => f.severity === 'blocking');
        if (gate.length > 0) {
          if (round >= pipeline.maxFixRounds) {
            const what = code.checkFailed
              ? 'The check of the project still fails'
              : 'Blocking findings of the factory remain';
            await setState('failed', 'code', {
              error: `${what} at the round limit (${pipeline.maxFixRounds}). "Retry" gives one more fix round.`,
            });
            await waitRetry();
          }
          findings = gate;
          round++;
          continue;
        }

        const results = await phase(pipeline.checks);
        allFindings = [...code.findings, ...results.flatMap((r) => r.findings)];
        const blocking = allFindings.filter((f) => f.severity === 'blocking');
        if (blocking.length === 0) break;
        if (round >= pipeline.maxFixRounds) {
          draft = true;
          break;
        }
        findings = blocking;
        round++;
      }
      if (changeSpec) {
        specMode = 'problem';
        needSpec = true;
        reviewPending = false;
        continue;
      }

      const openFindings = draft ? allFindings.filter((f) => f.severity === 'blocking').length : 0;
      const result = (merged: boolean): TaskWorkflowResult => ({
        draft,
        rounds: round,
        openFindings,
        merged,
        prRounds: prRound,
      });
      const pr = await publishPr(draft, allFindings);
      let note = pr.note;
      let ended = pr.ended;
      let route: Exclude<PrRoute, 'reply'>;
      for (;;) {
        const next = await followPr(pipeline, note, ended ? { kind: ended } : null);
        if ('end' in next) return result(next.end === 'merged');

        const maxPrRounds = pipeline.maxPrRounds ?? DEFAULT_MAX_PR_ROUNDS;
        if (prRound >= maxPrRounds) {
          await setState('failed', 'pr', {
            error: `A new "Request changes" review came at the limit of PR rounds (${maxPrRounds}). "Retry" gives one more PR round.`,
          });
          await waitRetry();
        }
        prRound++;
        round = 0;
        lastReviewId = Math.max(lastReviewId, ...next.reviewIds);
        const reviewIds = next.reviewIds;
        const started = await guarded('pr', () => startPrRound({ taskId, prRound, reviewIds }));
        const r = await triagePrRound(pipeline, started.override);
        if (r !== 'reply') {
          route = r;
          break;
        }
        const answered = await guarded('pr', () => answerPrRound({ taskId, prRound }));
        note = answered.note;
        ended = answered.ended;
      }
      needSpec = route === 'spec';
      if (needSpec) specMode = 'pr_feedback';
      reviewPending = true;
    }
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    await CancellationScope.nonCancellable(() =>
      setState('cancelled', current.step, { note: 'Cancelled by a person.' }),
    );
    return { draft: false, rounds: round, openFindings: 0, cancelled: true };
  }
}

function formatMinutes(m: number): string {
  return m % 60 === 0 ? `${m / 60} h` : `${m} min`;
}
