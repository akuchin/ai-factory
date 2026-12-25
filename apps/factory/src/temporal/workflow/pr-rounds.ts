import type { PrRoute } from '@ai-factory/shared';
import { mergeBaseText } from '../../domain/story';
import type { SyncTaskResult } from '../sync';
import { followPr, nextPrRound, startCiRound, triagePrRound } from './follow-pr';
import { act } from './options';
import { guarded, refreshRoundScripts } from './runtime';
import { syncBranch } from './sync-branch';
import { type Cycle, type PrState, type StepContext, type TaskNext, taskResult } from './task-steps';

interface PrRoundsState {
  readonly note: string;
  readonly ended: PrState['ended'];
  readonly waiting: boolean;
  readonly checkedTips: Readonly<Record<string, string>>;
  readonly scriptsNote: string | null;
}

type PrPassResult = { kind: 'wait'; state: PrRoundsState } | { kind: 'next'; next: TaskNext };

type Route = Exclude<PrRoute, 'reply'> | 'conflict' | 'push_replies' | 'fix_check';

function routed(cycle: Cycle, state: PrRoundsState, route: Route, roundSync: SyncTaskResult | null): PrPassResult {
  const { checkedTips, scriptsNote } = state;
  const base = { ...cycle, checkedTips, reviewPending: false, mergeConflict: null };
  if (route === 'fix_check') {
    const findings = roundSync?.check?.findings.filter((f) => f.severity === 'blocking') ?? [];
    const next = { ...base, syncFirst: false, pushReplies: true };
    return { kind: 'next', next: { step: 'code', cycle: next, start: { findings, round: 1 } } };
  }
  if (route === 'conflict' || route === 'push_replies') {
    const next = { ...base, syncFirst: true, pushReplies: route === 'push_replies' };
    return { kind: 'next', next: { step: 'code', cycle: next } };
  }
  // why: The sync before the triage does not count against maxConflictRounds: the round counts against maxPrRounds.
  const mergeConflict =
    roundSync?.result === 'conflict'
      ? mergeBaseText(`The task branch has a conflict with the base branch: ${roundSync.note}`, 'the base branch')
      : null;
  const after = { ...base, mergeConflict, reviewPending: true, scriptsNote };
  return {
    kind: 'next',
    next: route === 'spec' ? { step: 'spec', mode: 'pr_feedback', cycle: after } : { step: 'code', cycle: after },
  };
}

async function prRoundsPass(ctx: StepContext, cycle: Cycle, pr: PrState, state: PrRoundsState): Promise<PrPassResult> {
  const { w, input, pipeline } = ctx;
  const { rt, taskId } = w;
  const { note, ended, waiting } = state;
  const next = await followPr(w, pipeline, note, ended ? { kind: ended } : null, !input.story, waiting);
  if ('end' in next) return { kind: 'next', next: { step: 'done', result: taskResult(w, pr, next.end === 'merged') } };
  if ('conflict' in next) return routed(cycle, state, 'conflict', null);
  if ('ci' in next) {
    if (!(await startCiRound(w, next.ci.names))) {
      return { kind: 'wait', state: { ...state, ended: undefined, waiting: true } };
    }
    return routed(cycle, state, 'code', null);
  }

  await nextPrRound(w, pipeline, next.reviewIds);
  const reviewIds = next.reviewIds;
  const prRound = rt.prRound;
  const started = await guarded(w, 'pr', () => act.startPrRound({ taskId, prRound, reviewIds }));
  let { checkedTips, scriptsNote } = state;
  let roundSync: SyncTaskResult | null = null;
  if (!input.story && started.conflictMark) {
    const refreshed = await refreshRoundScripts(w);
    if (refreshed.changed) checkedTips = {};
    if (refreshed.note) scriptsNote = refreshed.note;
    const sync = await syncBranch(ctx, checkedTips);
    roundSync = sync;
    if (sync.check?.passed) checkedTips = sync.tips;
    await guarded(w, 'pr', () => act.savePrRoundSync({ taskId, prRound, sync }));
  }
  const synced: PrRoundsState = { ...state, waiting: false, checkedTips, scriptsNote };
  const route = await triagePrRound(w, pipeline, started.override);
  if (route !== 'reply') return routed(cycle, synced, route, roundSync);
  if (roundSync?.result === 'merged') {
    const failed = roundSync.check && !roundSync.check.passed;
    return routed(cycle, synced, failed ? 'fix_check' : 'push_replies', roundSync);
  }
  const answered = await guarded(w, 'pr', () => act.answerPrRound({ taskId, prRound }));
  return { kind: 'wait', state: { ...synced, note: answered.note, ended: answered.ended } };
}

export async function prRoundsStep(ctx: StepContext, cycle: Cycle, pr: PrState): Promise<TaskNext> {
  let state: PrRoundsState = {
    note: pr.note,
    ended: pr.ended,
    waiting: false,
    checkedTips: cycle.checkedTips,
    scriptsNote: null,
  };
  for (;;) {
    const result = await prRoundsPass(ctx, cycle, pr, state);
    if (result.kind === 'next') return result.next;
    state = result.state;
  }
}
