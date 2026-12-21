import { patched, setHandler } from '@temporalio/workflow';
import type { Finding, PrRoute, ResolvedPipeline, SpecProblemAction } from '@ai-factory/shared';
import { emptyRoundNote, mergeBaseText } from '../../domain/story';
import { resolveProblemSignal } from '../signals';
import type { SpecMode } from '../activities';
import type { BaselineCheckResult } from '../baseline-check';
import type { SyncRepo, SyncTaskResult } from '../sync';
import { runEpic } from './epic';
import { followPr, nextPrRound, publishPr, startCiRound, triagePrRound } from './follow-pr';
import { act, BASELINE_CHECK_PATCH, gitAct, WITH_SELECTION_PATCH } from './options';
import {
  cancelled,
  baselineActivity,
  createRuntime,
  failUntilRetry,
  guarded,
  loadTaskPipeline,
  phase,
  type Runtime,
  refreshRoundScripts,
  runCode,
  runPlan,
  setState,
  syncActivity,
  TaskCancelled,
  waitFor,
} from './runtime';
import { specStage } from './spec-stage';

export interface TaskWorkflowInput {
  taskId: number;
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

interface Cycle {
  readonly specChanges: number;
  readonly instruction: string | null;
  readonly reviewPending: boolean;
  readonly mergeConflict: string | null;
  readonly conflictRounds: number;
  readonly syncFirst: boolean;
  readonly pushReplies: boolean;
  readonly checkedTips: Readonly<Record<string, string>>;
  readonly scriptsNote?: string | null;
}

interface Push {
  draft: boolean;
  findings: Finding[];
  syncNote: string | null;
  noPush: boolean;
  emptyConflictRound: boolean;
  conflictCycle: Map<string, SyncRepo> | null;
  repos: SyncRepo[] | null;
}

interface PrState {
  note: string;
  ended: 'merged' | 'closed' | undefined;
  draft: boolean;
  openFindings: number;
}

type TaskNext =
  | { step: 'spec'; mode: SpecMode; cycle: Cycle }
  | { step: 'code'; cycle: Cycle; start?: { findings: Finding[]; round: number } }
  | { step: 'publish'; cycle: Cycle; push: Push }
  | { step: 'pr_rounds'; cycle: Cycle; pr: PrState }
  | { step: 'done'; result: TaskWorkflowResult };

type Decision = { action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null };

interface Ctx {
  w: Runtime;
  input: TaskWorkflowInput;
  pipeline: ResolvedPipeline;
  specPipeline: ResolvedPipeline;
  decision: { peek: () => Decision | null; clear: () => void };
  baselineDone: boolean;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Loop {
  c: Mutable<Cycle>;
  findings: Finding[];
  allFindings: Finding[];
  draft: boolean;
  changeSpec: boolean;
  syncNote: string | null;
  syncConflicts: number;
  noPush: boolean;
  emptyConflictRound: boolean;
  conflictCycle: Map<string, SyncRepo> | null;
  syncRepos: SyncRepo[] | null;
  scriptsNote: string | null;
}

const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const joinText = (...parts: (string | null)[]) => parts.filter(Boolean).join('\n\n') || null;

const taskResult = (w: Runtime, p: { draft: boolean; openFindings: number }, merged: boolean): TaskWorkflowResult => ({
  draft: p.draft,
  rounds: w.rt.round,
  openFindings: p.openFindings,
  merged,
  prRounds: w.rt.prRound,
});

export function baselineStopText(r: BaselineCheckResult): string {
  const sha = r.baseSha.slice(0, 7);
  const titles = r.findings.slice(0, 10).map((f) => `- ${f.title}`);
  const tail = r.logTail.slice(-20);
  return [
    `The check fails on the base branch before any change of the agent. Base: ${r.baseBranch} (${sha}).`,
    ...(titles.length ? ['Findings:', ...titles] : []),
    ...(tail.length ? ['Last log lines:', ...tail] : []),
    '"Retry" runs the check on the base branch again.',
  ].join('\n');
}

async function baselineGate({ w, pipeline }: Ctx): Promise<void> {
  await setState(w, 'coding', 'baseline');
  let force = false;
  for (;;) {
    const r = await guarded(w, 'baseline', () =>
      baselineActivity(pipeline.prepare, pipeline.check)({ taskId: w.taskId, force }),
    );
    if (r.result !== 'failed') return;
    await failUntilRetry(w, 'baseline', baselineStopText(r));
    await setState(w, 'coding', 'baseline');
    force = true;
  }
}

async function syncBranch({ w, pipeline }: Ctx, checkedTips: Readonly<Record<string, string>>) {
  const { rt, taskId } = w;
  await setState(w, 'coding', 'sync');
  const synced = await guarded(w, 'sync', () =>
    syncActivity(
      pipeline.prepare,
      pipeline.check,
    )({
      taskId,
      step: pipeline.code,
      check: pipeline.check,
      round: rt.round,
      prRound: rt.prRound,
      checkedTips,
    }),
  );
  if (rt.cancelRequested) throw new TaskCancelled();
  await setState(w, 'coding', 'sync', { note: synced.note });
  return synced;
}

async function specStep(ctx: Ctx, mode: SpecMode, cycle: Cycle): Promise<TaskNext> {
  const { w } = ctx;
  const { version, by, user, repos } = await specStage(w, { pipeline: ctx.specPipeline, mode });
  await guarded(w, 'spec', () =>
    gitAct.commitSpec({
      taskId: w.taskId,
      version,
      by,
      user,
      ...(patched(WITH_SELECTION_PATCH) && repos ? { repos } : {}),
    }),
  );
  return { step: 'code', cycle };
}

type Pass = 'continue' | 'break' | 'next';

async function codePass(ctx: Ctx, s: Loop): Promise<Pass> {
  const { w, pipeline } = ctx;
  const { rt, taskId } = w;
  const c = s.c;
  const merging = c.mergeConflict !== null;
  const code = await runCode(w, pipeline.code, {
    findings: s.findings,
    instruction: c.mergeConflict ? joinText(c.instruction, c.mergeConflict) : c.instruction,
    check: pipeline.check,
    prReview: c.reviewPending,
    mergeBase: merging,
    scriptsNote: s.scriptsNote,
  });
  s.scriptsNote = null;
  if (code.outcome === 'blocked') {
    ctx.decision.clear();
    await setState(w, 'needs_spec_change', 'code', {
      note:
        c.specChanges >= pipeline.maxSpecChanges
          ? `The spec changed ${c.specChanges} times. Only "Continue" or "Cancel" is possible.`
          : 'The agent found a blocking problem in the spec.',
    });
    await waitFor(w, () => {
      const d = ctx.decision.peek();
      return d !== null && (d.action === 'continue' || c.specChanges < pipeline.maxSpecChanges);
    });
    const d = ctx.decision.peek();
    if (!d) throw new Error('The spec problem was resolved with no decision.');
    if (d.action === 'change_spec') c.specChanges++;
    const { action, instruction } = d;
    const specChanges = c.specChanges;
    await guarded(w, 'code', () => act.recordDecision({ taskId, action, instruction, specChanges }));
    if (d.action === 'change_spec') {
      s.changeSpec = true;
      return 'break';
    }
    c.instruction = [c.instruction, d.instruction].filter(Boolean).join('\n\n') || null;
    return 'continue';
  }
  c.reviewPending = false;
  c.mergeConflict = null;
  s.syncRepos = null;
  if (pipeline.check && !code.checkFailed && code.tips) c.checkedTips = code.tips;
  // why: The conflict is still there: the merge or the sync finds it again with no cost of review and QA.
  // A person can also merge the base branch on GitHub. Then the merge or the sync is clean.
  s.emptyConflictRound = merging && code.noCommits === true;

  if (!s.emptyConflictRound) {
    const gate = code.findings.filter((f) => f.severity === 'blocking');
    if (gate.length > 0) {
      if (rt.round >= pipeline.maxFixRounds) {
        const what = code.checkFailed
          ? 'The check of the project still fails'
          : 'Blocking findings of the factory remain';
        await failUntilRetry(
          w,
          'code',
          `${what} at the round limit (${pipeline.maxFixRounds}). "Retry" gives one more fix round.`,
        );
      }
      s.findings = gate;
      rt.round++;
      return 'continue';
    }

    const results = await phase(w, pipeline.checks);
    s.allFindings = [...code.findings, ...results.flatMap((r) => r.findings)];
    const blocking = s.allFindings.filter((f) => f.severity === 'blocking');
    if (blocking.length > 0) {
      if (rt.round >= pipeline.maxFixRounds) {
        s.draft = true;
        s.syncNote = null;
        return 'break';
      }
      s.findings = blocking;
      rt.round++;
      return 'continue';
    }
  }
  return 'next';
}

async function syncPass(ctx: Ctx, s: Loop, firstSync: boolean): Promise<Pass> {
  const { w, input, pipeline } = ctx;
  const { rt } = w;
  const synced = await syncBranch(ctx, s.c.checkedTips);
  s.syncNote = synced.note;
  s.syncRepos = synced.repos;
  if (s.conflictCycle) {
    for (const r of synced.repos) {
      const had = s.conflictCycle.get(r.repo)?.conflictFiles ?? [];
      s.conflictCycle.set(r.repo, { ...r, conflictFiles: [...new Set([...had, ...r.conflictFiles])] });
    }
    if (firstSync && synced.result === 'up_to_date' && !s.c.pushReplies) {
      s.noPush = true;
      return 'break';
    }
  }
  if (synced.result === 'conflict') {
    const maxConflictRounds = input.story ? pipeline.epic.maxConflictRounds : pipeline.maxConflictRounds;
    const rounds = input.story ? s.c.conflictRounds : s.syncConflicts;
    if (rounds >= maxConflictRounds) {
      await failUntilRetry(
        w,
        'sync',
        `The task branch still has a conflict with the base branch after ${rounds} conflict rounds: ` +
          `${synced.note}${emptyRoundNote(s.emptyConflictRound)} "Retry" gives one more conflict round.`,
      );
    }
    s.syncConflicts++;
    if (input.story) s.c.conflictRounds++;
    s.c.mergeConflict = mergeBaseText(
      `The task branch has a conflict with the base branch: ${synced.note}`,
      'the base branch',
    );
    s.findings = [];
    return 'continue';
  }
  if (synced.check?.passed) s.c.checkedTips = synced.tips;
  if (!synced.check || synced.check.passed) return 'break';
  if (rt.round >= pipeline.maxFixRounds) {
    await failUntilRetry(
      w,
      'sync',
      `The check of the project still fails at the round limit (${pipeline.maxFixRounds}). ` +
        '"Retry" gives one more fix round.',
    );
  }
  s.findings = synced.check.findings.filter((f) => f.severity === 'blocking');
  rt.round++;
  return 'continue';
}

async function codeStep(
  ctx: Ctx,
  cycle: Cycle,
  start: { findings: Finding[]; round: number } = { findings: [], round: 0 },
): Promise<TaskNext> {
  ctx.w.rt.round = start.round;
  if (!ctx.baselineDone) {
    ctx.baselineDone = true;
    if (patched(BASELINE_CHECK_PATCH) && ctx.pipeline.baselineCheck) await baselineGate(ctx);
  }
  const { scriptsNote: carriedNote, ...plain } = cycle;
  const s: Loop = {
    c: { ...plain },
    findings: start.findings,
    allFindings: [],
    draft: false,
    changeSpec: false,
    syncNote: null,
    syncConflicts: 0,
    noPush: false,
    emptyConflictRound: false,
    conflictCycle: cycle.syncFirst && !ctx.input.story ? new Map() : null,
    syncRepos: null,
    scriptsNote: carriedNote ?? null,
  };
  for (;;) {
    const refreshed = await refreshRoundScripts(ctx.w);
    if (refreshed.changed) s.c.checkedTips = {};
    if (refreshed.note) s.scriptsNote = refreshed.note;
    const firstSync = s.c.syncFirst;
    if (!firstSync) {
      const pass = await codePass(ctx, s);
      if (pass === 'continue') continue;
      if (pass === 'break') break;
    }
    s.c.syncFirst = false;
    if ((await syncPass(ctx, s, firstSync)) === 'break') break;
  }
  if (s.changeSpec) return { step: 'spec', mode: 'problem', cycle: { ...s.c, reviewPending: false } };
  const { draft, allFindings: findings, syncNote, noPush, emptyConflictRound, conflictCycle, syncRepos: repos } = s;
  return {
    step: 'publish',
    cycle: { ...s.c },
    push: { draft, findings, syncNote, noPush, emptyConflictRound, conflictCycle, repos },
  };
}

async function publishStep(ctx: Ctx, cycle: Cycle, push: Push): Promise<TaskNext> {
  const { w, input, pipeline } = ctx;
  const { taskId } = w;
  const { draft, noPush } = push;
  const openFindings = draft ? push.findings.filter((f) => f.severity === 'blocking').length : 0;
  const noPr = input.story && !draft && pipeline.epic.storyPr === 'on_problem';
  const pr =
    noPr || noPush
      ? { note: push.syncNote ?? '', ended: undefined }
      : await publishPr(w, draft, push.findings, push.syncNote, push.repos);
  if (push.conflictCycle && !noPush && !pr.ended && !cycle.pushReplies) {
    const repos = [...push.conflictCycle.values()];
    await guarded(w, 'pr', () => act.finishConflictRound({ taskId, repos }));
  }

  if (input.story && !draft && !pr.ended) {
    const m = await guarded(w, 'merge', () =>
      noPr ? gitAct.mergeStoryBranch({ taskId }) : act.mergeStory({ taskId }),
    );
    if (m.merged) {
      await setState(w, 'merged', null, { note: m.note });
      return { step: 'done', result: taskResult(w, { draft, openFindings }, true) };
    }
    if ('moved' in m) {
      return { step: 'code', cycle: { ...cycle, syncFirst: true, mergeConflict: null, reviewPending: false } };
    }
    const maxConflictRounds = pipeline.epic.maxConflictRounds;
    if (cycle.conflictRounds >= maxConflictRounds) {
      await failUntilRetry(
        w,
        'merge',
        `The factory cannot merge the story PR into the epic branch after ${cycle.conflictRounds} conflict rounds: ` +
          `${withStop(m.conflict)}${emptyRoundNote(push.emptyConflictRound)} "Retry" gives one more conflict round.`,
      );
    }
    const mergeConflict = mergeBaseText(
      `The story cannot merge into the base branch (${m.conflict}). Other stories of the epic changed the base branch.`,
      'the merged stories',
    );
    return {
      step: 'code',
      cycle: { ...cycle, conflictRounds: cycle.conflictRounds + 1, mergeConflict, reviewPending: false },
    };
  }
  return {
    step: 'pr_rounds',
    cycle: { ...cycle, pushReplies: false },
    pr: { note: pr.note, ended: pr.ended, draft, openFindings },
  };
}

async function prRoundsStep(ctx: Ctx, cycle: Cycle, pr: PrState): Promise<TaskNext> {
  const { w, input, pipeline } = ctx;
  const { rt, taskId } = w;
  let { note, ended } = pr;
  let route: Exclude<PrRoute, 'reply'> | 'conflict' | 'push_replies' | 'fix_check';
  let roundSync: SyncTaskResult | null = null;
  let checkedTips = cycle.checkedTips;
  let scriptsNote: string | null = null;
  let waiting = false;
  for (;;) {
    const next = await followPr(w, pipeline, note, ended ? { kind: ended } : null, !input.story, waiting);
    waiting = false;
    if ('end' in next) return { step: 'done', result: taskResult(w, pr, next.end === 'merged') };
    if ('conflict' in next) {
      route = 'conflict';
      break;
    }
    if ('ci' in next) {
      if (!(await startCiRound(w, next.ci.names))) {
        ended = undefined;
        waiting = true;
        continue;
      }
      route = 'code';
      roundSync = null;
      break;
    }

    await nextPrRound(w, pipeline, next.reviewIds);
    const reviewIds = next.reviewIds;
    const prRound = rt.prRound;
    const started = await guarded(w, 'pr', () => act.startPrRound({ taskId, prRound, reviewIds }));
    roundSync = null;
    if (!input.story && started.conflictMark) {
      const refreshed = await refreshRoundScripts(w);
      if (refreshed.changed) checkedTips = {};
      if (refreshed.note) scriptsNote = refreshed.note;
      const sync = await syncBranch(ctx, checkedTips);
      roundSync = sync;
      if (sync.check?.passed) checkedTips = sync.tips;
      await guarded(w, 'pr', () => act.savePrRoundSync({ taskId, prRound, sync }));
    }
    const r = await triagePrRound(w, pipeline, started.override);
    if (r !== 'reply') {
      route = r;
      break;
    }
    if (roundSync?.result === 'merged') {
      route = roundSync.check && !roundSync.check.passed ? 'fix_check' : 'push_replies';
      break;
    }
    const answered = await guarded(w, 'pr', () => act.answerPrRound({ taskId, prRound }));
    note = answered.note;
    ended = answered.ended;
  }
  if (route === 'fix_check') {
    const findings = roundSync?.check?.findings.filter((f) => f.severity === 'blocking') ?? [];
    const next = {
      ...cycle,
      checkedTips,
      reviewPending: false,
      mergeConflict: null,
      syncFirst: false,
      pushReplies: true,
    };
    return { step: 'code', cycle: next, start: { findings, round: 1 } };
  }
  if (route === 'conflict' || route === 'push_replies') {
    const next = { ...cycle, checkedTips, reviewPending: false, mergeConflict: null, syncFirst: true };
    return { step: 'code', cycle: { ...next, pushReplies: route === 'push_replies' } };
  }
  // why: The sync before the triage does not count against maxConflictRounds: the round counts against maxPrRounds.
  const mergeConflict =
    roundSync?.result === 'conflict'
      ? mergeBaseText(`The task branch has a conflict with the base branch: ${roundSync.note}`, 'the base branch')
      : null;
  const after = { ...cycle, checkedTips, mergeConflict, reviewPending: true, scriptsNote };
  return route === 'spec' ? { step: 'spec', mode: 'pr_feedback', cycle: after } : { step: 'code', cycle: after };
}

function runStep(ctx: Ctx, next: Exclude<TaskNext, { step: 'done' }>): Promise<TaskNext> {
  switch (next.step) {
    case 'spec':
      return specStep(ctx, next.mode, next.cycle);
    case 'code':
      return codeStep(ctx, next.cycle, next.start);
    case 'publish':
      return publishStep(ctx, next.cycle, next.push);
    case 'pr_rounds':
      return prRoundsStep(ctx, next.cycle, next.pr);
  }
}

async function runSteps(ctx: Ctx, first: TaskNext): Promise<TaskWorkflowResult> {
  for (let next = first; ; next = await runStep(ctx, next)) {
    if (next.step === 'done') return next.result;
  }
}

export async function taskWorkflow(input: TaskWorkflowInput): Promise<TaskWorkflowResult> {
  const w = createRuntime(input.taskId);
  let decision: Decision | null = null;
  setHandler(resolveProblemSignal, (d) => {
    if (w.rt.current.state === 'needs_spec_change') decision = d;
  });
  const peek = () => decision;
  const clear = () => {
    decision = null;
  };

  try {
    await setState(w, 'queued', null);
    const pipeline = await loadTaskPipeline(w);
    const specPipeline: ResolvedPipeline = input.story
      ? { ...pipeline, specApproval: pipeline.epic.storySpecApproval }
      : pipeline;

    if (pipeline.epic.autoSplit && !input.story) {
      const split = await runPlan(w, pipeline.plan, 'split');
      if (split.planStories > 1) {
        await guarded(w, 'plan', () => act.makeEpic({ taskId: input.taskId }));
        const r = await runEpic(w, input.taskId, pipeline, split);
        return {
          draft: false,
          rounds: 0,
          openFindings: 0,
          merged: r.merged,
          ...(r.cancelled ? { cancelled: true } : {}),
        };
      }
    }

    const cycle: Cycle = {
      specChanges: 0,
      instruction: null,
      reviewPending: false,
      mergeConflict: null,
      conflictRounds: 0,
      syncFirst: false,
      pushReplies: false,
      checkedTips: {},
    };
    return await runSteps(
      { w, input, pipeline, specPipeline, decision: { peek, clear }, baselineDone: false },
      { step: 'spec', mode: 'new', cycle },
    );
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    await cancelled(w);
    return { draft: false, rounds: w.rt.round, openFindings: 0, cancelled: true };
  }
}
