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
  getExternalWorkflowHandle,
  isCancellation,
  ParentClosePolicy,
  patched,
  proxyActivities,
  setHandler,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import {
  type ApprovalUser,
  type EpicPlan,
  type Finding,
  type Pipeline,
  type ResolvedPipeline,
  type ResolvedStep,
  resolvePipeline,
  type PipelineCheck,
  type PrRoute,
  type PrRouteOverride,
  readyStories,
  type SpecApprovalKind,
  type SpecProblemAction,
  type TaskState,
} from '@ai-factory/shared';
import { errorText } from './error-text';
import type { Activities, SpecMode, StepInput, StepResult } from './activities';
import type { CodeStepResult, PlanStepResult, SpecStepResult, TriageStepResult } from './deps';
import type { SyncRepo, SyncTaskResult } from './sync';
import {
  baseInput,
  codeInput,
  planInput,
  readCode,
  readPlan,
  readSpec,
  readTriage,
  type SpecRun,
  specInput,
} from './step-roles';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const cancelSignal = defineSignal('cancel');
/** The version is the one that the person saw. The factory refuses an old version. */
export const approveSpecSignal = defineSignal<[{ version: number; user?: ApprovalUser }]>('approveSpec');
export const requestChangesSignal = defineSignal('requestChanges');
export const resolveProblemSignal =
  defineSignal<[{ action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null }]>('resolveProblem');
export const stateQuery = defineQuery<{ state: TaskState; step: string | null; round: number }>('state');

/**
 * The decisions of a person about an epic. "skip": the dependent stories can start. "restart": a new workflow of a
 * story that ended with no merge. "retry_sync": a person fixed the conflict of the sync. "resolve_sync": a sync story
 * merges the default branch. "replan": a new plan version for the stories that did not start.
 */
export type EpicAction =
  | { action: 'skip'; key: string }
  | { action: 'restart'; key: string }
  | { action: 'retry_sync' }
  | { action: 'resolve_sync' }
  | { action: 'replan'; instruction: string };
export const epicActionSignal = defineSignal<[EpicAction]>('epicAction');

/** The poller sends what it sees on GitHub. The workflow takes only the events that it waits for. */
export type PrEvent =
  | { kind: 'merged' }
  | { kind: 'closed' }
  | { kind: 'reopened' }
  | { kind: 'review'; reviewIds: number[] };
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');
/** The poller sends it for each new conflict mark. The workflow decides with `prConflict` of the task pipeline. */
export const resolveConflictSignal = defineSignal<[{ source: 'person' | 'poller' }]>('resolveConflict');

const WAITED_PR_EVENTS: Partial<Record<TaskState, PrEvent['kind'][]>> = {
  pr_ready: ['merged', 'closed', 'review'],
  pr_closed: ['merged', 'reopened'],
};

export interface TaskWorkflowInput {
  taskId: number;
  /** A story of an epic: the spec approval of the epic settings, and the merge into the epic branch. */
  story?: boolean;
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
  startEpic,
  syncEpic,
  mergeStory,
  mergeStoryBranch,
  cleanupEpic,
  makeEpic,
  openEpicPr,
  createFixStory,
  createSyncStory,
  skipStory,
  finishConflictRound,
  savePrRoundSync,
} = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 20 },
});

/**
 * A workflow that was in a PR round at the deploy of the triage replays its history with no triage step.
 * Its round keeps the route of that time: a fix round in the code.
 */
const TRIAGE_PATCH = 'pr-triage';
const SPEC_TRANSLATION_PATCH = 'spec-translation';

// One attempt: the activity catches its own errors, and the review does not wait for the translation.
const { translateSpec } = proxyActivities<Activities>({
  startToCloseTimeout: '10 minutes',
  retry: { maximumAttempts: 1 },
});
const EPIC_FINAL_SYNC_PATCH = 'epic-final-sync';
/** A workflow history from before the sync with the base branch replays with no sync. See docs/PIPELINE.md. */
const PUSH_SYNC_PATCH = 'task-push-sync';
/** A workflow history from before the conflict round pushes the branch with the conflict. */
const PUSH_CONFLICT_PATCH = 'task-push-conflict';
/** A workflow history from before the conflict round of a waiting PR never leaves followPr() for a conflict. */
const PR_CONFLICT_ROUND_PATCH = 'pr-conflict-round';
/** A workflow history from before the sync before the triage starts the triage of a PR with a conflict mark at once. */
const PR_ROUND_SYNC_PATCH = 'pr-round-sync';
/** A history from before it runs review and QA after a conflict round with no new commit. */
const EMPTY_CONFLICT_ROUND_PATCH = 'empty-conflict-round';

const emptyRoundNote = (empty: boolean) =>
  empty ? ' The agent made no commit in the last conflict round: read the log of its run.' : '';
const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The merge command with the name of the base branch is in the code contract (the flag mergeBase). */
function mergeBaseText(reason: string, keep: string): string {
  return `${reason} Merge the base branch first, as the conflict round rule tells. Keep the behavior of the spec and of ${keep}.`;
}

function agentStep(step: ResolvedStep, check: Pipeline['check']) {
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

/** The sync can run the check-only run: the same timeouts as a code step with a check. */
function syncActivity(step: ResolvedStep, check: Pipeline['check']) {
  return proxyActivities<Activities>({
    startToCloseTimeout: `${step.maxSeconds + (check?.maxSeconds ?? 0) + 600} seconds`,
    heartbeatTimeout: '15 seconds',
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: { initialInterval: '2s', backoffCoefficient: 2, maximumInterval: '30s', maximumAttempts: 10 },
  }).syncTaskBranch;
}

class TaskCancelled extends Error {}

type StepExtras = {
  specMode?: SpecMode;
  instruction?: string | null;
  check?: PipelineCheck | null;
  prReview?: boolean;
  mergeBase?: boolean;
  findings?: Finding[];
};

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
      });
    default:
      return baseInput(c);
  }
}

/** The signals, the state, and the steps that a task and an epic share. */
function createRuntime(taskId: number) {
  const rt = {
    stopRequested: false,
    retryRequested: false,
    cancelRequested: false,
    approved: null as number | null,
    approvedUser: null as ApprovalUser | null,
    reviewVersion: null as number | null,
    changesRequested: false,
    running: null as CancellationScope | null,
    current: { state: 'queued', step: null, round: 0 } as { state: TaskState; step: string | null; round: number },
    round: 0,
    prRound: 0,
    lastReviewId: 0,
    prEvent: null as PrEvent | null,
    conflictRequest: null as 'person' | 'poller' | null,
  };

  setHandler(stopSignal, () => {
    rt.stopRequested = true;
    rt.running?.cancel();
  });
  setHandler(retrySignal, () => {
    rt.retryRequested = true;
  });
  setHandler(cancelSignal, () => {
    rt.cancelRequested = true;
    rt.running?.cancel();
  });
  setHandler(approveSpecSignal, ({ version, user }) => {
    // The workflow ignores an approval of another version, for example from a page that was open during a revision.
    if (rt.current.state === 'spec_review' && version === rt.reviewVersion) {
      rt.approved = version;
      rt.approvedUser = user ?? null;
    }
  });
  setHandler(requestChangesSignal, () => {
    if (rt.current.state === 'spec_review') rt.changesRequested = true;
  });
  setHandler(prEventSignal, (e) => {
    if (!WAITED_PR_EVENTS[rt.current.state]?.includes(e.kind)) return;
    if (e.kind !== 'review') {
      rt.prEvent = e;
      return;
    }
    // A merge or a close that came first wins. Two reviews before the next poll go to one PR round.
    const fresh = e.reviewIds.filter((id) => id > rt.lastReviewId);
    const pending = rt.prEvent?.kind === 'review' ? rt.prEvent.reviewIds : [];
    if (fresh.length && (rt.prEvent === null || rt.prEvent.kind === 'review')) {
      rt.prEvent = { kind: 'review', reviewIds: [...new Set([...pending, ...fresh])] };
    }
  });
  setHandler(resolveConflictSignal, ({ source }) => {
    if (rt.current.state !== 'pr_ready') return;
    // A later poller request must not hide the click of a person.
    if (rt.conflictRequest !== 'person') rt.conflictRequest = source;
  });
  setHandler(stateQuery, () => rt.current);

  async function setState(state: TaskState, step: string | null, extra: { note?: string; error?: string } = {}) {
    rt.current = { state, step, round: rt.round };
    await recordState({ taskId, state, step, round: rt.round, ...extra });
  }

  /** Returns false after the timeout. */
  async function waitFor(fn: () => boolean, timeoutMs?: number): Promise<boolean> {
    const done =
      timeoutMs === undefined
        ? await condition(() => rt.cancelRequested || fn()).then(() => true)
        : await condition(() => rt.cancelRequested || fn(), timeoutMs);
    if (rt.cancelRequested) throw new TaskCancelled();
    return done;
  }

  // TypeScript narrows the field to null in the callers: the signal handler sets it.
  const takePrEvent = () => rt.prEvent;

  async function waitRetry(): Promise<void> {
    await waitFor(() => rt.retryRequested);
    rt.retryRequested = false;
    rt.stopRequested = false;
  }

  /** A code run with the outcome "blocked" is a result, not a failure. */
  async function phase(steps: ResolvedStep[], extras: StepExtras = {}): Promise<StepResult[]> {
    const first = steps[0];
    if (!first) throw new Error('A phase needs at least one step.');
    const stepName = steps.map((s) => s.name).join('+');
    for (;;) {
      if (rt.cancelRequested) throw new TaskCancelled();
      if (rt.stopRequested) {
        await setState('stopped', stepName, { error: 'Stopped by a person.' });
      } else {
        await setState(first.state, stepName);
        // A signal during setState finds no running scope. Check the flags before the agent starts.
        if (rt.cancelRequested) throw new TaskCancelled();
        if (rt.stopRequested) continue;
        const scope = new CancellationScope();
        rt.running = scope;
        const settled = await scope.run(() =>
          Promise.allSettled(
            steps.map((s) =>
              agentStep(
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
        const results = settled
          .filter((r): r is PromiseFulfilledResult<StepResult> => r.status === 'fulfilled')
          .map((r) => r.value);

        if (rt.stopRequested || errors.some((e) => isCancellation(e.reason))) {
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

  /** The stored result has no role field. The typed run functions below cast it: the step that they start has the role. */
  async function runOne(step: ResolvedStep, extras: StepExtras = {}): Promise<StepResult> {
    const [r] = await phase([step], extras);
    if (!r) throw new Error(`The step ${step.name} returned no result.`);
    return r;
  }

  const runSpec = async (step: ResolvedStep, mode: SpecMode, instruction: string | null = null) =>
    readSpec((await runOne(step, { specMode: mode, instruction })) as SpecStepResult);
  const runPlan = async (step: ResolvedStep, mode: SpecMode) =>
    readPlan((await runOne(step, { specMode: mode })) as PlanStepResult);
  const runCode = async (step: ResolvedStep, extras: StepExtras) =>
    readCode((await runOne(step, extras)) as CodeStepResult);
  const runTriage = async (step: ResolvedStep) => readTriage((await runOne(step)) as TriageStepResult);

  async function guarded<T>(stepName: string, fn: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        if (rt.cancelRequested) throw new TaskCancelled();
        await setState('failed', stepName, { error: errorText(err) });
        await waitRetry();
      }
    }
  }

  async function loadTaskPipeline(): Promise<ResolvedPipeline> {
    for (;;) {
      const loaded = await loadPipeline({ taskId });
      if (loaded.ok) return resolvePipeline(loaded.pipeline);
      await setState('failed', 'pipeline', { error: loaded.error });
      await waitRetry();
    }
  }

  /** The plan of an epic uses the same review: the plan step writes a spec version. */
  async function specStage(
    pipeline: ResolvedPipeline,
    firstMode: SpecMode,
    step: ResolvedStep = pipeline.spec,
    instruction: string | null = null,
    /** The split check of a task already wrote the first plan version. */
    first: SpecRun | null = null,
  ): Promise<{ version: number; by: SpecApprovalKind; user: ApprovalUser | null }> {
    let mode = firstMode;
    let given = first;
    let autoFix = false;
    const what = step.role === 'plan' ? 'Plan' : 'Spec';
    for (;;) {
      const r = given ?? (await runSpec(step, mode, instruction));
      given = null;
      const version = r.specVersion;
      // A Mermaid error starts one more run automatically, one time for each version that a person did not see.
      if (r.mermaidErrors > 0 && !autoFix) {
        autoFix = true;
        mode = 'revise';
        continue;
      }
      autoFix = false;
      if (pipeline.specApproval === 'auto') return { version, by: 'auto', user: null };
      const questionsMode = pipeline.specApproval === 'questions';
      // A version with a Mermaid error after the automatic run waits for a person.
      const clean = r.mermaidErrors === 0;
      if (questionsMode && clean && r.openQuestions === 0) return { version, by: 'no_questions', user: null };

      rt.approved = null;
      rt.approvedUser = null;
      rt.changesRequested = false;
      rt.reviewVersion = version;
      const { openQuestions } = r;
      const timeoutMinutes = pipeline.questionTimeoutMinutes;
      const timed = questionsMode && clean && openQuestions !== null && openQuestions > 0 && timeoutMinutes > 0;
      await setState('spec_review', step.role === 'plan' ? 'plan' : 'spec', {
        note: timed
          ? `Spec v${version} has ${openQuestions} open questions. ` +
            `With no answer in ${formatMinutes(timeoutMinutes)} and no open comments, ` +
            'the factory takes the recommended options.'
          : `${what} v${version} waits for a review.`,
      });
      if (patched(SPEC_TRANSLATION_PATCH)) {
        try {
          await translateSpec({ taskId, version });
        } catch {
          // The activity writes the error in the log. The dashboard shows English.
        }
      }
      const reviewed = () => rt.approved !== null || rt.changesRequested;
      if (timed && !(await waitFor(reviewed, timeoutMinutes * 60_000))) {
        const { accepted } = await acceptRecommended({ taskId, version });
        if (accepted) return { version, by: 'timeout', user: null };
        await waitFor(reviewed);
      } else if (!timed) {
        await waitFor(reviewed);
      }
      if (rt.approved !== null) return { version: rt.approved, by: 'person', user: rt.approvedUser };
      mode = 'revise';
    }
  }

  /** The override "spec" needs no triage: the spec agent reads all remarks. */
  async function triagePrRound(
    pipeline: ResolvedPipeline,
    override: PrRouteOverride | null | undefined,
  ): Promise<PrRoute> {
    if (!patched(TRIAGE_PATCH)) return 'code';
    if (override === 'spec') return 'spec';
    return (await runTriage(pipeline.triage)).prRoute;
  }

  /** A push over the commits of a person waits for "Retry" (overwrite) or "Cancel". */
  async function publishPr(draft: boolean, findings: Finding[], syncNote: string | null = null) {
    let overwrite = false;
    for (;;) {
      const pr = await guarded('pr', () =>
        openPullRequest({ taskId, draft, findings, prRound: rt.prRound, overwrite }),
      );
      if (!pr.conflict) return syncNote ? { ...pr, note: `${syncNote} ${pr.note}` } : pr;
      await setState('failed', 'pr', { error: pr.conflict });
      await waitRetry();
      overwrite = true;
    }
  }

  /**
   * The task waits for the merge, the close, or a "Request changes" review of the PR.
   * After a close with no merge, it waits prClosedDays for a reopen.
   * `first`: the PR step found the PR merged or closed during a PR round.
   * `conflictRound`: a usual task also returns for an accepted conflict request (see "prConflict" in docs/PIPELINE.md).
   */
  async function followPr(
    pipeline: ResolvedPipeline,
    note: string,
    first: PrEvent | null,
    conflictRound = false,
  ): Promise<{ end: 'merged' | 'closed' } | { reviewIds: number[] } | { conflict: true }> {
    let e = first;
    rt.prEvent = null;
    rt.conflictRequest = null;
    if (!e) await setState('pr_ready', null, { note });
    const accepted = () =>
      conflictRound &&
      (rt.conflictRequest === 'person' || (rt.conflictRequest === 'poller' && pipeline.prConflict === 'auto'));
    for (;;) {
      if (!e) {
        await waitFor(() => rt.prEvent !== null || accepted());
        e = takePrEvent();
        rt.prEvent = null;
        if (!e) {
          rt.conflictRequest = null;
          // patched() must not run in the wait condition.
          if (patched(PR_CONFLICT_ROUND_PATCH)) return { conflict: true };
        }
        continue;
      }
      if (e.kind === 'review') return { reviewIds: e.reviewIds };
      if (e.kind === 'merged') {
        await setState('merged', null, { note: 'The PR is merged.' });
        return { end: 'merged' };
      }
      const days = pipeline.prClosedDays;
      await setState('pr_closed', null, {
        note: `The PR is closed with no merge. To continue, reopen it in ${days} days and select "Request changes".`,
      });
      if (!(await waitFor(() => rt.prEvent !== null, days * 24 * 3600_000))) {
        await setState('pr_closed', null, { note: `The PR is closed with no merge. No reopen in ${days} days.` });
        return { end: 'closed' };
      }
      e = takePrEvent();
      rt.prEvent = null;
      if (e?.kind === 'reopened') {
        e = null;
        await setState('pr_ready', null, { note: 'The PR is open again.' });
      }
    }
  }

  /** Returns false at the limit of PR rounds until "Retry". The caller then starts the next round. */
  async function nextPrRound(pipeline: ResolvedPipeline, reviewIds: number[]): Promise<void> {
    const maxPrRounds = pipeline.maxPrRounds;
    if (rt.prRound >= maxPrRounds) {
      await setState('failed', 'pr', {
        error: `A new "Request changes" review came at the limit of PR rounds (${maxPrRounds}). "Retry" gives one more PR round.`,
      });
      await waitRetry();
    }
    rt.prRound++;
    rt.round = 0;
    rt.lastReviewId = Math.max(rt.lastReviewId, ...reviewIds);
  }

  async function cancelled(): Promise<void> {
    await CancellationScope.nonCancellable(() =>
      setState('cancelled', rt.current.step, { note: 'Cancelled by a person.' }),
    );
  }

  return {
    rt,
    setState,
    waitFor,
    waitRetry,
    phase,
    runSpec,
    runPlan,
    runCode,
    runTriage,
    guarded,
    loadTaskPipeline,
    specStage,
    triagePrRound,
    publishPr,
    followPr,
    nextPrRound,
    cancelled,
  };
}

const joinText = (...parts: (string | null)[]) => parts.filter(Boolean).join('\n\n') || null;

export async function taskWorkflow(input: TaskWorkflowInput): Promise<TaskWorkflowResult> {
  const { taskId } = input;
  const w = createRuntime(taskId);
  const { rt, setState, waitFor, waitRetry, runPlan, runCode, phase, guarded } = w;
  let decision: { action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null } | null = null;
  setHandler(resolveProblemSignal, (d) => {
    if (rt.current.state === 'needs_spec_change') decision = d;
  });
  // TypeScript narrows `decision` to null in the workflow body: the signal handler sets it.
  const takeDecision = () => decision;

  async function syncBranch(pipeline: ResolvedPipeline) {
    await setState('coding', 'sync');
    const synced = await guarded('sync', () =>
      syncActivity(
        pipeline.code,
        pipeline.check,
      )({
        taskId,
        step: pipeline.code,
        check: pipeline.check,
        round: rt.round,
        prRound: rt.prRound,
      }),
    );
    if (rt.cancelRequested) throw new TaskCancelled();
    await setState('coding', 'sync', { note: synced.note });
    return synced;
  }

  try {
    await setState('queued', null);
    const pipeline = await w.loadTaskPipeline();
    const specPipeline: ResolvedPipeline = input.story
      ? { ...pipeline, specApproval: pipeline.epic.storySpecApproval }
      : pipeline;
    const maxConflictRounds = pipeline.epic.maxConflictRounds;

    if (pipeline.epic.autoSplit && !input.story) {
      const split = await runPlan(pipeline.plan, 'split');
      if (split.planStories > 1) {
        await makeEpic({ taskId });
        const r = await runEpic(w, taskId, pipeline, split);
        return {
          draft: false,
          rounds: 0,
          openFindings: 0,
          merged: r.merged,
          ...(r.cancelled ? { cancelled: true } : {}),
        };
      }
    }

    let specMode: SpecMode = 'new';
    let specChanges = 0;
    let instruction: string | null = null;
    let needSpec = true;
    // The first code run of a PR round gets the review. It keeps it after "Continue" on a blocked run.
    let reviewPending = false;
    // A story PR that GitHub cannot merge into the epic branch, or a sync conflict of a usual task: the next code run
    // merges the base branch.
    let mergeConflict: string | null = null;
    let conflictRounds = 0;
    // A conflict round of a waiting PR: the cycle starts with the sync and runs no code before it.
    let syncFirst = false;
    // A "reply" round after a clean sync before the triage: the push of the PR round posts the replies.
    let pushReplies = false;
    for (;;) {
      // Per repository: the base of the last sync and the conflict files of all syncs of the cycle.
      const conflictCycle = syncFirst ? new Map<string, SyncRepo>() : null;
      let noPush = false;
      let emptyConflictRound = false;
      if (needSpec) {
        const { version, by, user } = await w.specStage(specPipeline, specMode);
        await guarded('spec', () => commitSpec({ taskId, version, by, user }));
      }
      rt.round = 0;

      let findings: Finding[] = [];
      let allFindings: Finding[] = [];
      let draft = false;
      let changeSpec = false;
      let syncNote: string | null = null;
      // The inner loop starts again at each push cycle, so the count starts again at 0.
      let syncConflicts = 0;
      for (;;) {
        const firstSync = syncFirst;
        if (!syncFirst) {
          const merging = mergeConflict !== null;
          const code = await runCode(pipeline.code, {
            findings,
            instruction: mergeConflict ? joinText(instruction, mergeConflict) : instruction,
            check: pipeline.check,
            prReview: reviewPending,
            mergeBase: merging,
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
          mergeConflict = null;
          // The conflict is still there: the merge or the sync finds it again with no cost of review and QA.
          // A person can also fix the branch by hand. Then the merge or the sync is clean.
          emptyConflictRound = merging && code.noCommits === true && patched(EMPTY_CONFLICT_ROUND_PATCH);

          if (!emptyConflictRound) {
            // The factory findings (the check and protected files) come before review and QA.
            const gate = code.findings.filter((f) => f.severity === 'blocking');
            if (gate.length > 0) {
              if (rt.round >= pipeline.maxFixRounds) {
                const what = code.checkFailed
                  ? 'The check of the project still fails'
                  : 'Blocking findings of the factory remain';
                await setState('failed', 'code', {
                  error: `${what} at the round limit (${pipeline.maxFixRounds}). "Retry" gives one more fix round.`,
                });
                await waitRetry();
              }
              findings = gate;
              rt.round++;
              continue;
            }

            const results = await phase(pipeline.checks);
            allFindings = [...code.findings, ...results.flatMap((r) => r.findings)];
            const blocking = allFindings.filter((f) => f.severity === 'blocking');
            if (blocking.length > 0) {
              if (rt.round >= pipeline.maxFixRounds) {
                draft = true;
                // A draft PR has no sync. The note of an earlier sync in this loop is old.
                syncNote = null;
                break;
              }
              findings = blocking;
              rt.round++;
              continue;
            }
          }
          if (input.story || !patched(PUSH_SYNC_PATCH)) break;
        }
        syncFirst = false;
        const synced = await syncBranch(pipeline);
        syncNote = synced.note;
        if (conflictCycle) {
          for (const r of synced.repos) {
            const had = conflictCycle.get(r.repo)?.conflictFiles ?? [];
            conflictCycle.set(r.repo, { ...r, conflictFiles: [...new Set([...had, ...r.conflictFiles])] });
          }
          if (firstSync && synced.result === 'up_to_date' && !pushReplies) {
            noPush = true;
            break;
          }
        }
        if (synced.result === 'conflict' && patched(PUSH_CONFLICT_PATCH)) {
          if (syncConflicts >= pipeline.maxConflictRounds) {
            await setState('failed', 'sync', {
              error:
                `The task branch still has a conflict with the base branch after ${syncConflicts} conflict rounds: ` +
                `${synced.note}${emptyRoundNote(emptyConflictRound)} "Retry" gives one more conflict round.`,
            });
            await waitRetry();
          }
          syncConflicts++;
          mergeConflict = mergeBaseText(
            `The task branch has a conflict with the base branch: ${synced.note}`,
            'the base branch',
          );
          findings = [];
          continue;
        }
        if (!synced.check || synced.check.passed) break;
        if (rt.round >= pipeline.maxFixRounds) {
          await setState('failed', 'sync', {
            error:
              `The check of the project still fails at the round limit (${pipeline.maxFixRounds}). ` +
              '"Retry" gives one more fix round.',
          });
          await waitRetry();
        }
        findings = synced.check.findings.filter((f) => f.severity === 'blocking');
        rt.round++;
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
        rounds: rt.round,
        openFindings,
        merged,
        prRounds: rt.prRound,
      });
      // A story with no PR: the factory merges its branch. A draft story gets a PR and waits for a person.
      const noPr = input.story && !draft && pipeline.epic.storyPr === 'on_problem';
      const pr =
        noPr || noPush ? { note: syncNote ?? '', ended: undefined } : await w.publishPr(draft, allFindings, syncNote);
      if (conflictCycle && !noPush && !pr.ended && !pushReplies) {
        const repos = [...conflictCycle.values()];
        await guarded('pr', () => finishConflictRound({ taskId, repos }));
      }

      if (input.story && !draft && !pr.ended) {
        const m = await guarded('merge', () => (noPr ? mergeStoryBranch({ taskId }) : mergeStory({ taskId })));
        if (m.merged) {
          await setState('merged', null, { note: m.note });
          return result(true);
        }
        if (conflictRounds >= maxConflictRounds) {
          await setState('failed', 'merge', {
            error:
              `The factory cannot merge the story PR into the epic branch after ${conflictRounds} conflict rounds: ` +
              `${withStop(m.conflict)}${emptyRoundNote(emptyConflictRound)} "Retry" gives one more conflict round.`,
          });
          await waitRetry();
        }
        conflictRounds++;
        mergeConflict = mergeBaseText(
          `The story cannot merge into the base branch (${m.conflict}). Other stories of the epic changed the base branch.`,
          'the merged stories',
        );
        needSpec = false;
        reviewPending = false;
        continue;
      }

      let note = pr.note;
      let ended = pr.ended;
      let route: Exclude<PrRoute, 'reply'> | 'conflict' | 'push_replies';
      let roundSync: SyncTaskResult | null = null;
      pushReplies = false;
      for (;;) {
        const next = await w.followPr(pipeline, note, ended ? { kind: ended } : null, !input.story);
        if ('end' in next) return result(next.end === 'merged');
        if ('conflict' in next) {
          route = 'conflict';
          break;
        }

        await w.nextPrRound(pipeline, next.reviewIds);
        const reviewIds = next.reviewIds;
        const prRound = rt.prRound;
        const started = await guarded('pr', () => startPrRound({ taskId, prRound, reviewIds }));
        roundSync = null;
        if (!input.story && started.conflictMark && patched(PR_ROUND_SYNC_PATCH)) {
          const sync = await syncBranch(pipeline);
          roundSync = sync;
          await guarded('pr', () => savePrRoundSync({ taskId, prRound, sync }));
        }
        const r = await w.triagePrRound(pipeline, started.override);
        if (r !== 'reply') {
          route = r;
          break;
        }
        if (roundSync?.result === 'merged') {
          route = 'push_replies';
          break;
        }
        const answered = await guarded('pr', () => answerPrRound({ taskId, prRound }));
        note = answered.note;
        ended = answered.ended;
      }
      if (route === 'conflict' || route === 'push_replies') {
        needSpec = false;
        reviewPending = false;
        mergeConflict = null;
        syncFirst = true;
        pushReplies = route === 'push_replies';
        continue;
      }
      // The sync before the triage does not count against maxConflictRounds: the round counts against maxPrRounds.
      mergeConflict =
        roundSync?.result === 'conflict'
          ? mergeBaseText(`The task branch has a conflict with the base branch: ${roundSync.note}`, 'the base branch')
          : null;
      needSpec = route === 'spec';
      if (needSpec) specMode = 'pr_feedback';
      reviewPending = true;
    }
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    await w.cancelled();
    return { draft: false, rounds: rt.round, openFindings: 0, cancelled: true };
  }
}

export interface EpicWorkflowResult {
  merged: boolean;
  cancelled?: boolean;
  stories: number;
}

interface StoryRef {
  key: string;
  taskId: number;
  workflowId: string;
}

/**
 * An epic: the plan step and its review, then the stories as child workflows on the epic branch, then one PR from
 * the epic branch to the default branch. See "Epics" in docs/DECISIONS.md.
 */
export async function epicWorkflow(input: TaskWorkflowInput): Promise<EpicWorkflowResult> {
  const w = createRuntime(input.taskId);
  try {
    await w.setState('queued', null);
    const pipeline = await w.loadTaskPipeline();
    return await runEpic(w, input.taskId, pipeline, null);
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    await w.cancelled();
    return { merged: false, cancelled: true, stories: 0 };
  }
}

type Runtime = ReturnType<typeof createRuntime>;

/** `first`: the plan run of the split check of a task. null: the epic starts with a new plan run. */
async function runEpic(
  w: Runtime,
  taskId: number,
  pipeline: ResolvedPipeline,
  first: SpecRun | null,
): Promise<EpicWorkflowResult> {
  const { rt, setState, waitFor, guarded } = w;
  let action: EpicAction | null = null;
  setHandler(epicActionSignal, (a) => {
    if (rt.current.state === 'epic_blocked' || rt.current.state === 'stories_running') action = a;
  });
  const takeAction = () => action;

  const refs = new Map<string, StoryRef>();
  const running = new Set<string>();
  const finished: { key: string; result: TaskWorkflowResult | null; error: string | null }[] = [];
  let plan: EpicPlan = { stories: [] };

  async function launch(key: string): Promise<void> {
    const ref = refs.get(key);
    if (!ref) throw new Error(`The story ${key} has no task.`);
    running.add(key);
    const child = await startChild(taskWorkflow, {
      workflowId: ref.workflowId,
      args: [{ taskId: ref.taskId, story: true }],
      // A person can cancel the epic and keep the stories, or the other way round. The epic signals a cancel itself.
      parentClosePolicy: ParentClosePolicy.ABANDON,
      // "restart" starts a new workflow of a story that ended.
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
    });
    child.result().then(
      (result) => finished.push({ key, result, error: null }),
      (err) => finished.push({ key, result: null, error: errorText(err) }),
    );
  }

  /** Until the story merges. A story that ends with no merge waits for "restart" or "skip". */
  async function runStory(key: string, note: string): Promise<'merged' | 'skipped'> {
    await launch(key);
    await setState('stories_running', 'pr', { note });
    for (;;) {
      await waitFor(() => finished.length > 0 || action !== null);
      const f = finished.shift();
      if (f) {
        running.delete(f.key);
        if (f.result?.merged) return 'merged';
        await setState('epic_blocked', f.key, { error: storyEndText(f.key, f.result, f.error) });
      }
      const a = takeAction();
      action = null;
      if (a?.action === 'restart' && a.key === key && !running.has(key)) {
        await launch(key);
        await setState('stories_running', 'pr', { note });
      } else if (a?.action === 'skip' && a.key === key && !running.has(key)) {
        return 'skipped';
      }
    }
  }

  try {
    const planStep = pipeline.plan;
    const settings = pipeline.epic;
    const planPipeline: ResolvedPipeline = { ...pipeline, specApproval: 'manual' };

    const applyPlan = async (version: number, user: ApprovalUser | null) => {
      const started = await guarded('epic', () => startEpic({ taskId, version, user }));
      plan = started.plan;
      for (const s of started.stories) refs.set(s.key, s);
    };
    const firstPlan = await w.specStage(planPipeline, 'new', planStep, null, first);
    await applyPlan(firstPlan.version, firstPlan.user);

    const done = new Set<string>();
    const startedKeys = new Set<string>();
    const blocked = new Map<string, string>();
    let syncNeeded = false;
    let syncStories = 0;
    let lastNote = '';

    for (;;) {
      for (let f = finished.shift(); f; f = finished.shift()) {
        running.delete(f.key);
        if (f.result?.merged) {
          done.add(f.key);
          blocked.delete(f.key);
          syncNeeded = true;
        } else {
          blocked.set(f.key, storyEndText(f.key, f.result, f.error));
        }
      }

      const a = takeAction();
      action = null;
      if (a?.action === 'skip' && refs.has(a.key) && !running.has(a.key) && !done.has(a.key)) {
        const ref = refs.get(a.key);
        if (ref) await skipStory({ taskId: ref.taskId, skipped: true });
        done.add(a.key);
        startedKeys.add(a.key);
        blocked.delete(a.key);
      } else if (a?.action === 'restart' && blocked.has(a.key) && !running.has(a.key)) {
        blocked.delete(a.key);
        startedKeys.add(a.key);
        await launch(a.key);
      } else if (a?.action === 'retry_sync' && blocked.has('sync')) {
        blocked.delete('sync');
        syncNeeded = true;
      } else if (a?.action === 'resolve_sync' && blocked.has('sync')) {
        blocked.delete('sync');
        syncStories++;
        const ref = await guarded('sync', () => createSyncStory({ taskId, n: syncStories }));
        refs.set(ref.key, ref);
        startedKeys.add(ref.key);
        await launch(ref.key);
      } else if (a?.action === 'replan') {
        const { version, user } = await w.specStage(planPipeline, 'replan', planStep, a.instruction || null);
        await applyPlan(version, user);
        for (const key of [...blocked.keys()]) if (key !== 'sync' && !refs.has(key)) blocked.delete(key);
        lastNote = '';
      }

      const total = plan.stories.length;
      // The final PR goes to the default branch: the epic branch takes its new commits first.
      if (plan.stories.every((s) => done.has(s.key)) && running.size === 0 && !blocked.has('sync')) {
        if (!syncNeeded || !patched(EPIC_FINAL_SYNC_PATCH)) break;
        syncNeeded = false;
        const s = await guarded('sync', () => syncEpic({ taskId }));
        if (!s.conflict) break;
        blocked.set('sync', `The sync of the epic branch with the default branch has a conflict: ${s.conflict}`);
      }

      const ready = blocked.has('sync')
        ? []
        : readyStories(plan, { done, started: startedKeys, running, max: settings.maxParallelStories });
      if (ready.length && syncNeeded) {
        syncNeeded = false;
        const s = await guarded('sync', () => syncEpic({ taskId }));
        if (s.conflict) {
          blocked.set('sync', `The sync of the epic branch with the default branch has a conflict: ${s.conflict}`);
          continue;
        }
      }
      for (const s of ready) {
        startedKeys.add(s.key);
        await launch(s.key);
      }

      const merged = plan.stories.filter((s) => done.has(s.key)).length;
      const runningText = [...running].join(', ') || 'none';
      if (blocked.size) {
        const error = [...blocked.values()].join('\n');
        if (lastNote !== `blocked:${error}`) {
          lastNote = `blocked:${error}`;
          await setState('epic_blocked', [...blocked.keys()][0] ?? null, { error });
        }
      } else if (running.size === 0) {
        // Each story that did not start waits for a story that is not done. This happens only after a "replan"
        // that removed a dependency of a running story.
        blocked.set('plan', 'No story can start: each remaining story depends on a story that is not in the plan.');
        continue;
      } else {
        const note = `${merged}/${total} stories merged. Running: ${runningText}.`;
        if (lastNote !== note) {
          lastNote = note;
          await setState('stories_running', null, { note });
        }
      }
      await waitFor(() => finished.length > 0 || action !== null);
    }

    for (;;) {
      const pr = await guarded('pr', () => openEpicPr({ taskId, prRound: rt.prRound }));
      const next = await w.followPr(pipeline, pr.note, pr.ended ? { kind: pr.ended } : null);
      if ('end' in next) {
        if (next.end === 'merged') await cleanupEpic({ taskId });
        return { merged: next.end === 'merged', stories: plan.stories.length };
      }
      // An epic waits with no conflict round, so this does not occur.
      if ('conflict' in next) continue;
      await w.nextPrRound(pipeline, next.reviewIds);
      const prRound = rt.prRound;
      const reviewIds = next.reviewIds;
      await guarded('pr', () => startPrRound({ taskId, prRound, reviewIds }));
      const sync = patched(EPIC_FINAL_SYNC_PATCH) ? await guarded('sync', () => syncEpic({ taskId })) : null;
      const fix = await guarded('pr', () => createFixStory({ taskId, prRound, conflict: sync?.conflict ?? null }));
      refs.set(fix.key, fix);
      await runStory(fix.key, `PR round ${prRound}: the story ${fix.key} fixes the review of the final PR.`);
    }
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    for (const key of running) {
      const ref = refs.get(key);
      if (!ref) continue;
      await getExternalWorkflowHandle(ref.workflowId)
        .signal(cancelSignal)
        .catch(() => undefined);
    }
    await w.cancelled();
    return { merged: false, cancelled: true, stories: plan.stories.length };
  }
}

function storyEndText(key: string, result: TaskWorkflowResult | null, error: string | null): string {
  if (error) return `The story ${key} stopped with an error: ${error}`;
  if (result?.cancelled) return `The story ${key} is cancelled. Select "Restart", "Skip", or "Replan".`;
  return `The PR of the story ${key} is closed with no merge. Select "Restart", "Skip", or "Replan".`;
}

function formatMinutes(m: number): string {
  return m % 60 === 0 ? `${m / 60} h` : `${m} min`;
}
