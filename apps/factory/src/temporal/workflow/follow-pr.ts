import { patched } from '@temporalio/workflow';
import type { Finding, PrRoute, PrRouteOverride, ResolvedPipeline } from '@ai-factory/shared';
import type { PrEvent } from '../../domain/pr';
import type { SyncRepo } from '../sync';
import { act, gitAct, PR_CHECKS_PATCH, TRIAGE_PATCH } from './options';
import { failUntilRetry, guarded, type Runtime, runTriage, setState, takePrEvent, waitFor, waitRetry } from './runtime';

export async function triagePrRound(
  w: Runtime,
  pipeline: ResolvedPipeline,
  override: PrRouteOverride | null | undefined,
): Promise<PrRoute> {
  if (!patched(TRIAGE_PATCH)) return 'code';
  if (override === 'spec') return 'spec';
  return (await runTriage(w, pipeline.triage)).prRoute;
}

export async function publishPr(
  w: Runtime,
  draft: boolean,
  findings: Finding[],
  syncNote: string | null = null,
  repos: SyncRepo[] | null = null,
) {
  const { taskId } = w;
  let overwrite = false;
  for (;;) {
    const pr = await guarded(w, 'pr', () =>
      gitAct.openPullRequest({
        taskId,
        draft,
        findings,
        prRound: w.rt.prRound,
        overwrite,
        ...(repos ? { repos } : {}),
      }),
    );
    if (!pr.conflict) return syncNote ? { ...pr, note: `${syncNote} ${pr.note}` } : pr;
    await setState(w, 'failed', 'pr', { error: pr.conflict });
    await waitRetry(w);
    overwrite = true;
  }
}

type Settled = { ci: { names: string[] | null } } | { event: PrEvent | null };

const nameList = (names: string[]) => (names.length ? names.join(', ') : 'unknown');
const minutes = (n: number) => n * 60_000;

async function readyWithMark(w: Runtime, note: string, failed: string[] | null): Promise<Settled> {
  if (failed) await act.setPrChecksMark({ taskId: w.taskId, names: failed });
  await setState(w, 'pr_ready', null, { note });
  return { event: null };
}

const takeChecks = (rt: Runtime['rt']) => {
  const found = rt.checks;
  rt.checks = null;
  return found;
};

async function waitChecks(w: Runtime, pipeline: ResolvedPipeline, pushNote: string): Promise<Settled> {
  const { rt } = w;
  rt.checks = null;
  if (await guarded(w, 'pr', () => act.hasNoPrChecks({ taskId: w.taskId }))) {
    return readyWithMark(w, `${pushNote} The PR has no CI checks.`, null);
  }
  await setState(w, 'pr_checks', null, { note: pushNote });
  const startedAt = Date.now();
  const noCheckAt = startedAt + minutes(pipeline.prChecksNoCheckMinutes);
  const timeoutAt = startedAt + minutes(pipeline.prChecksTimeoutMinutes);
  let pending: string[] = [];
  let sawNone = false;
  for (;;) {
    if (rt.prEvent) return { event: rt.prEvent };
    const found = takeChecks(rt);
    if (found?.result === 'passed') return readyWithMark(w, 'The CI checks passed.', null);
    if (found?.result === 'failed') {
      const names = nameList(found.names);
      if (pipeline.prChecks === 'auto' && rt.ciRounds < pipeline.maxCiRounds) return { ci: { names: found.names } };
      if (pipeline.prChecks === 'auto') {
        return readyWithMark(
          w,
          `The CI checks failed: ${names}. The limit of CI rounds (${pipeline.maxCiRounds}) is reached. "Fix checks" gives one more round.`,
          found.names,
        );
      }
      return readyWithMark(w, `The CI checks failed: ${names}. "Fix checks" starts a CI round.`, found.names);
    }
    if (found?.result === 'pending') {
      pending = found.names;
      sawNone = false;
    }
    if (found?.result === 'none') sawNone = true;
    const now = Date.now();
    if (sawNone && now >= noCheckAt) return readyWithMark(w, 'The PR has no CI checks.', null);
    if (now >= timeoutAt) {
      const note = pending.length
        ? `The CI checks did not end in ${pipeline.prChecksTimeoutMinutes} minutes. Pending checks: ${nameList(pending)}.`
        : `The CI checks did not end in ${pipeline.prChecksTimeoutMinutes} minutes.`;
      return readyWithMark(w, note, null);
    }
    const next = sawNone ? Math.min(noCheckAt, timeoutAt) : timeoutAt;
    await waitFor(w, () => rt.prEvent !== null || rt.checks !== null, Math.max(next - now, 1));
  }
}

export async function followPr(
  w: Runtime,
  pipeline: ResolvedPipeline,
  note: string,
  first: PrEvent | null,
  conflictRound = false,
  ready = false,
): Promise<
  { end: 'merged' | 'closed' } | { reviewIds: number[] } | { conflict: true } | { ci: { names: string[] | null } }
> {
  const { rt } = w;
  const checks = patched(PR_CHECKS_PATCH) && conflictRound && pipeline.prChecks !== 'off';
  let e = first;
  rt.prEvent = null;
  rt.conflictRequest = null;
  rt.fixChecksRequest = false;
  const settle = async (text: string): Promise<Settled> => {
    if (checks) return waitChecks(w, pipeline, text);
    await setState(w, 'pr_ready', null, { note: text });
    return { event: null };
  };
  if (!e && !ready) {
    const settled = await settle(note);
    if ('ci' in settled) return settled;
    e = settled.event;
    if (e) rt.prEvent = null;
  }
  const accepted = () =>
    conflictRound &&
    (rt.conflictRequest === 'person' || (rt.conflictRequest === 'poller' && pipeline.prConflict === 'auto'));
  for (;;) {
    if (!e) {
      await waitFor(w, () => rt.prEvent !== null || accepted() || (checks && rt.fixChecksRequest));
      if (checks && rt.fixChecksRequest) {
        rt.fixChecksRequest = false;
        return { ci: { names: null } };
      }
      e = takePrEvent(w);
      rt.prEvent = null;
      if (!e) {
        rt.conflictRequest = null;
        return { conflict: true };
      }
      continue;
    }
    if (e.kind === 'review') return { reviewIds: e.reviewIds };
    if (e.kind === 'merged') {
      await setState(w, 'merged', null, { note: 'The PR is merged.' });
      return { end: 'merged' };
    }
    const days = pipeline.prClosedDays;
    await setState(w, 'pr_closed', null, {
      note: `The PR is closed with no merge. To continue, reopen it in ${days} days and select "Request changes".`,
    });
    if (!(await waitFor(w, () => rt.prEvent !== null, days * 24 * 3600_000))) {
      await setState(w, 'pr_closed', null, { note: `The PR is closed with no merge. No reopen in ${days} days.` });
      return { end: 'closed' };
    }
    e = takePrEvent(w);
    rt.prEvent = null;
    if (e?.kind === 'reopened') {
      const settled = await settle('The PR is open again.');
      if ('ci' in settled) return settled;
      e = settled.event;
      if (e) rt.prEvent = null;
    }
  }
}

export async function startCiRound(w: Runtime, names: string[] | null): Promise<boolean> {
  const { rt, taskId } = w;
  const prRound = rt.prRound + 1;
  const started = await guarded(w, 'pr', () => act.startCiRound({ taskId, prRound, names }));
  if (!started.started) {
    const failed = nameList(started.names);
    await readyWithMark(
      w,
      `The factory has no CI failure text for the failed checks: ${failed}. "Fix checks" tries again.`,
      started.names,
    );
    return false;
  }
  rt.prRound = prRound;
  rt.ciRounds++;
  rt.round = 0;
  return true;
}

export async function nextPrRound(w: Runtime, pipeline: ResolvedPipeline, reviewIds: number[]): Promise<void> {
  const { rt } = w;
  const maxPrRounds = pipeline.maxPrRounds;
  const counted = patched(PR_CHECKS_PATCH) ? rt.prRound - rt.ciRounds : rt.prRound;
  if (counted >= maxPrRounds) {
    await failUntilRetry(
      w,
      'pr',
      `A new "Request changes" review came at the limit of PR rounds (${maxPrRounds}). "Retry" gives one more PR round.`,
    );
  }
  rt.prRound++;
  rt.round = 0;
  rt.lastReviewId = Math.max(rt.lastReviewId, ...reviewIds);
}
