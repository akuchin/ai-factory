import { patched } from '@temporalio/workflow';
import type { Finding } from '@ai-factory/shared';
import { emptyRoundNote, mergeBaseText } from '../../domain/story';
import type { SyncRepo } from '../sync';
import { baselineGate } from './baseline-gate';
import { act, BASELINE_CHECK_PATCH } from './options';
import { failUntilRetry, guarded, phase, refreshRoundScripts, runCode, setState, waitFor } from './runtime';
import { syncBranch } from './sync-branch';
import type { Cycle, Push, StepContext, TaskNext } from './task-steps';

interface LoopState {
  readonly cycle: Omit<Cycle, 'scriptsNote'>;
  readonly scriptsNote: string | null;
  readonly findings: readonly Finding[];
  readonly reviewFindings: readonly Finding[];
  readonly syncConflicts: number;
  readonly emptyConflictRound: boolean;
  readonly conflictCycle: ReadonlyMap<string, SyncRepo> | null;
}

type CodePassResult =
  | { kind: 'repeat'; state: LoopState }
  | { kind: 'fix'; state: LoopState }
  | { kind: 'sync'; state: LoopState }
  | { kind: 'change_spec'; cycle: Cycle }
  | { kind: 'publish'; cycle: Cycle; push: Push };

type SyncPassResult = Extract<CodePassResult, { kind: 'repeat' | 'fix' | 'publish' }>;

const joinText = (...parts: (string | null)[]) => parts.filter(Boolean).join('\n\n') || null;

async function codePass(ctx: StepContext, state: LoopState): Promise<CodePassResult> {
  const { w, pipeline } = ctx;
  const { rt, taskId } = w;
  const { cycle } = state;
  const merging = cycle.mergeConflict !== null;
  const code = await runCode(w, pipeline.code, {
    findings: [...state.findings],
    instruction: cycle.mergeConflict ? joinText(cycle.instruction, cycle.mergeConflict) : cycle.instruction,
    check: pipeline.check,
    prReview: cycle.reviewPending,
    mergeBase: merging,
    scriptsNote: state.scriptsNote,
  });
  const ran: LoopState = { ...state, scriptsNote: null };
  if (code.outcome === 'blocked') {
    ctx.decision.clear();
    await setState(w, 'needs_spec_change', 'code', {
      note:
        cycle.specChanges >= pipeline.maxSpecChanges
          ? `The spec changed ${cycle.specChanges} times. Only "Continue" or "Cancel" is possible.`
          : 'The agent found a blocking problem in the spec.',
    });
    await waitFor(w, () => {
      const d = ctx.decision.peek();
      return d !== null && (d.action === 'continue' || cycle.specChanges < pipeline.maxSpecChanges);
    });
    const d = ctx.decision.peek();
    if (!d) throw new Error('The spec problem was resolved with no decision.');
    const { action, instruction } = d;
    const specChanges = action === 'change_spec' ? cycle.specChanges + 1 : cycle.specChanges;
    await guarded(w, 'code', () => act.recordDecision({ taskId, action, instruction, specChanges }));
    if (action === 'change_spec') {
      return { kind: 'change_spec', cycle: { ...cycle, specChanges, reviewPending: false } };
    }
    const instructions = joinText(cycle.instruction, instruction);
    return { kind: 'repeat', state: { ...ran, cycle: { ...cycle, instruction: instructions } } };
  }
  const checkedTips = pipeline.check && !code.checkFailed && code.tips ? code.tips : cycle.checkedTips;
  const merged: LoopState = {
    ...ran,
    cycle: { ...cycle, reviewPending: false, mergeConflict: null, checkedTips },
    // why: The conflict is still there: the merge or the sync finds it again with no cost of review and QA.
    // A person can also merge the base branch on GitHub. Then the merge or the sync is clean.
    emptyConflictRound: merging && code.noCommits === true,
  };
  if (merged.emptyConflictRound) return { kind: 'sync', state: merged };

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
    return { kind: 'fix', state: { ...merged, findings: gate } };
  }

  const results = await phase(w, pipeline.checks);
  const reviewFindings = [...code.findings, ...results.flatMap((r) => r.findings)];
  const reviewed: LoopState = { ...merged, reviewFindings };
  const blocking = reviewFindings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) return { kind: 'sync', state: reviewed };
  if (rt.round < pipeline.maxFixRounds) return { kind: 'fix', state: { ...reviewed, findings: blocking } };
  return {
    kind: 'publish',
    cycle: reviewed.cycle,
    push: {
      draft: true,
      findings: reviewFindings,
      syncNote: null,
      noPush: false,
      emptyConflictRound: false,
      conflictCycle: reviewed.conflictCycle,
      repos: null,
    },
  };
}

function addConflictFiles(
  before: ReadonlyMap<string, SyncRepo>,
  repos: readonly SyncRepo[],
): ReadonlyMap<string, SyncRepo> {
  const after = new Map(before);
  for (const r of repos) {
    const had = after.get(r.repo)?.conflictFiles ?? [];
    after.set(r.repo, { ...r, conflictFiles: [...new Set([...had, ...r.conflictFiles])] });
  }
  return after;
}

async function syncPass(ctx: StepContext, state: LoopState): Promise<SyncPassResult> {
  const { w, input, pipeline } = ctx;
  const { rt } = w;
  const firstSync = state.cycle.syncFirst;
  const cycle = { ...state.cycle, syncFirst: false };
  const synced = await syncBranch(ctx, cycle.checkedTips);
  const conflictCycle = state.conflictCycle && addConflictFiles(state.conflictCycle, synced.repos);
  const push: Push = {
    draft: false,
    findings: state.reviewFindings,
    syncNote: synced.note,
    noPush: false,
    emptyConflictRound: state.emptyConflictRound,
    conflictCycle,
    repos: synced.repos,
  };
  if (conflictCycle && firstSync && synced.result === 'up_to_date' && !cycle.pushReplies) {
    return { kind: 'publish', cycle, push: { ...push, noPush: true } };
  }
  if (synced.result === 'conflict') {
    const maxConflictRounds = input.story ? pipeline.epic.maxConflictRounds : pipeline.maxConflictRounds;
    const rounds = input.story ? cycle.conflictRounds : state.syncConflicts;
    if (rounds >= maxConflictRounds) {
      await failUntilRetry(
        w,
        'sync',
        `The task branch still has a conflict with the base branch after ${rounds} conflict rounds: ` +
          `${synced.note}${emptyRoundNote(state.emptyConflictRound)} "Retry" gives one more conflict round.`,
      );
    }
    const mergeConflict = mergeBaseText(
      `The task branch has a conflict with the base branch: ${synced.note}`,
      'the base branch',
    );
    const conflictRounds = input.story ? cycle.conflictRounds + 1 : cycle.conflictRounds;
    return {
      kind: 'repeat',
      state: {
        ...state,
        cycle: { ...cycle, conflictRounds, mergeConflict },
        findings: [],
        syncConflicts: state.syncConflicts + 1,
        conflictCycle,
      },
    };
  }
  const checked = synced.check?.passed ? { ...cycle, checkedTips: synced.tips } : cycle;
  if (!synced.check || synced.check.passed) return { kind: 'publish', cycle: checked, push };
  if (rt.round >= pipeline.maxFixRounds) {
    await failUntilRetry(
      w,
      'sync',
      `The check of the project still fails at the round limit (${pipeline.maxFixRounds}). ` +
        '"Retry" gives one more fix round.',
    );
  }
  const findings = synced.check.findings.filter((f) => f.severity === 'blocking');
  return { kind: 'fix', state: { ...state, cycle: checked, findings, conflictCycle } };
}

export async function codeStep(
  ctx: StepContext,
  cycle: Cycle,
  start: { findings: readonly Finding[]; round: number } = { findings: [], round: 0 },
): Promise<TaskNext> {
  const { rt } = ctx.w;
  rt.round = start.round;
  if (!cycle.baselineDone && patched(BASELINE_CHECK_PATCH) && ctx.pipeline.baselineCheck) await baselineGate(ctx);
  const { scriptsNote: carriedNote, ...plain } = cycle;
  let state: LoopState = {
    cycle: { ...plain, baselineDone: true },
    scriptsNote: carriedNote ?? null,
    findings: start.findings,
    reviewFindings: [],
    syncConflicts: 0,
    emptyConflictRound: false,
    conflictCycle: cycle.syncFirst && !ctx.input.story ? new Map() : null,
  };
  for (;;) {
    const refreshed = await refreshRoundScripts(ctx.w);
    const current: LoopState = {
      ...state,
      cycle: refreshed.changed ? { ...state.cycle, checkedTips: {} } : state.cycle,
      scriptsNote: refreshed.note || state.scriptsNote,
    };
    let result: CodePassResult = current.cycle.syncFirst
      ? { kind: 'sync', state: current }
      : await codePass(ctx, current);
    if (result.kind === 'sync') result = await syncPass(ctx, result.state);
    switch (result.kind) {
      case 'repeat':
        state = result.state;
        break;
      case 'fix':
        rt.round++;
        state = result.state;
        break;
      case 'change_spec':
        return { step: 'spec', mode: 'problem', cycle: result.cycle };
      case 'publish':
        return { step: 'publish', cycle: result.cycle, push: result.push };
    }
  }
}
