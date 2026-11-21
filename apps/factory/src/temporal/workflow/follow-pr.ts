import { patched } from '@temporalio/workflow';
import type { Finding, PrRoute, PrRouteOverride, ResolvedPipeline } from '@ai-factory/shared';
import type { PrEvent } from '../signals';
import { act, PR_CONFLICT_ROUND_PATCH, TRIAGE_PATCH } from './options';
import { failUntilRetry, guarded, type Runtime, runTriage, setState, takePrEvent, waitFor, waitRetry } from './runtime';

/** The override "spec" needs no triage: the spec agent reads all remarks. */
export async function triagePrRound(
  w: Runtime,
  pipeline: ResolvedPipeline,
  override: PrRouteOverride | null | undefined,
): Promise<PrRoute> {
  if (!patched(TRIAGE_PATCH)) return 'code';
  if (override === 'spec') return 'spec';
  return (await runTriage(w, pipeline.triage)).prRoute;
}

/** A push over the commits of a person waits for "Retry" (overwrite) or "Cancel". */
export async function publishPr(w: Runtime, draft: boolean, findings: Finding[], syncNote: string | null = null) {
  const { taskId } = w;
  let overwrite = false;
  for (;;) {
    const pr = await guarded(w, 'pr', () =>
      act.openPullRequest({ taskId, draft, findings, prRound: w.rt.prRound, overwrite }),
    );
    if (!pr.conflict) return syncNote ? { ...pr, note: `${syncNote} ${pr.note}` } : pr;
    await setState(w, 'failed', 'pr', { error: pr.conflict });
    await waitRetry(w);
    overwrite = true;
  }
}

/**
 * The task waits for the merge, the close, or a "Request changes" review of the PR.
 * After a close with no merge, it waits prClosedDays for a reopen.
 * `first`: the PR step found the PR merged or closed during a PR round.
 * `conflictRound`: a usual task also returns for an accepted conflict request (see "prConflict" in docs/PIPELINE.md).
 */
export async function followPr(
  w: Runtime,
  pipeline: ResolvedPipeline,
  note: string,
  first: PrEvent | null,
  conflictRound = false,
): Promise<{ end: 'merged' | 'closed' } | { reviewIds: number[] } | { conflict: true }> {
  const { rt } = w;
  let e = first;
  rt.prEvent = null;
  rt.conflictRequest = null;
  if (!e) await setState(w, 'pr_ready', null, { note });
  const accepted = () =>
    conflictRound &&
    (rt.conflictRequest === 'person' || (rt.conflictRequest === 'poller' && pipeline.prConflict === 'auto'));
  for (;;) {
    if (!e) {
      await waitFor(w, () => rt.prEvent !== null || accepted());
      e = takePrEvent(w);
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
      e = null;
      await setState(w, 'pr_ready', null, { note: 'The PR is open again.' });
    }
  }
}

/** At the limit of PR rounds it waits for "Retry". Then it starts the next round. */
export async function nextPrRound(w: Runtime, pipeline: ResolvedPipeline, reviewIds: number[]): Promise<void> {
  const { rt } = w;
  const maxPrRounds = pipeline.maxPrRounds;
  if (rt.prRound >= maxPrRounds) {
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
