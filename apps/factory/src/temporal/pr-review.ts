import { type PrRouteOverride, routeOverride } from '@ai-factory/shared';
import { type ReviewThread, TRUSTED_ASSOCIATIONS } from '../github/github';
import { simulatedPrRound } from '../github/simulated-pr';
import type { NewPrRound, PrReviewInput, PrRoundSync, PrTestCase } from '../domain/pr';
import { log } from '../util';
import { type Deps, repoOf, requireTask } from './deps';
import type { SyncTaskResult } from './sync';

const FACTORY_PREFIX = 'AI Factory:';

/** A review that the poller found and GitHub does not show now. */
export const UNKNOWN_AUTHOR = 'unknown';

/**
 * The input of a PR round: the "Request changes" reviews, their threads, and the open threads of earlier reviews.
 * The factory takes only the comments of trusted people and its own replies.
 */
export function roundFromThreads(reviews: NewPrRound['reviews'], threads: ReviewThread[]): NewPrRound['comments'] {
  const ids = new Set(reviews.map((r) => r.id));
  const trusted = (c: ReviewThread['comments'][number]) => TRUSTED_ASSOCIATIONS.includes(c.association);
  return threads.flatMap((t) => {
    const [first, ...rest] = t.comments;
    if (t.resolved || !first || !trusted(first)) return [];
    const replies = rest.filter((c) => trusted(c) || c.body.startsWith(FACTORY_PREFIX));
    const body = replies.length
      ? `${first.body}\n\nReplies in the thread:\n${replies.map((c) => `- ${c.author}: ${c.body.replace(/\s+/g, ' ').trim()}`).join('\n')}`
      : first.body;
    const reviewId = first.reviewId;
    return [
      {
        id: first.id,
        reviewId,
        path: t.path,
        line: t.line,
        author: first.author,
        body,
        earlier: reviewId === null || !ids.has(reviewId),
      },
    ];
  });
}

export function prTestCases(input: PrReviewInput): PrTestCase[] {
  return [...input.reviews.map((r) => ({ ...r, path: null, line: null })), ...input.comments].flatMap((x) =>
    x.kind === 'test' ? [{ id: x.id, path: x.path, line: x.line, remark: x.body, reason: x.reason ?? '' }] : [],
  );
}

/** A task with no PR number has a simulated PR. */
export async function startPrRound(
  { config, store, github }: Deps,
  input: { taskId: number; prRound: number; reviewIds: number[] },
): Promise<{ reviewers: string[]; comments: number; override: PrRouteOverride | null; conflictMark: boolean }> {
  const task = await requireTask(store, input.taskId);
  let round: NewPrRound;
  if (task.prNumber === null) {
    round = simulatedPrRound((await store.lastIssueBody(task.id)) ?? '');
  } else {
    const repo = repoOf(config, task.repo);
    const wanted = new Set(input.reviewIds);
    const reviews = (await github.listReviews(repo, task.prNumber))
      .filter((r) => wanted.has(r.id))
      .map((r) => ({ id: r.id, author: r.author, body: r.body, url: r.url, submittedAt: r.submittedAt }));
    const threads = await github.reviewThreads(repo, task.prNumber);
    round = { reviews, comments: roundFromThreads(reviews, threads) };
  }
  // The poller found the reviews. If GitHub does not show them now, the IDs still mark them as taken.
  const known = new Set(round.reviews.map((r) => r.id));
  for (const id of input.reviewIds) {
    if (!known.has(id)) round.reviews.push({ id, author: UNKNOWN_AUTHOR, body: '', url: null, submittedAt: null });
  }
  const override = routeOverride(round.reviews.map((r) => r.body));
  await store.startPrRound(task.id, input.prRound, round, override);
  const reviewers = [...new Set(round.reviews.map((r) => r.author))];
  log(
    'pr',
    `task ${task.id}: PR round ${input.prRound} for the review of ${reviewers.join(', ')}, ` +
      `${round.comments.length} threads${override ? `, the reviewer set the route "${override}"` : ''}.`,
  );
  return { reviewers, comments: round.comments.length, override, conflictMark: task.prConflictBase !== null };
}

export function prRoundSync(sync: SyncTaskResult): PrRoundSync {
  let check: PrRoundSync['check'] = 'none';
  if (sync.check) check = sync.check.passed ? 'passed' : 'failed';
  return {
    result: sync.result === 'up_to_date' ? 'no_new_commits' : sync.result,
    note: sync.note,
    check,
    repos: sync.repos.map((r) => ({ repo: r.repo, baseBranch: r.baseBranch, files: r.conflictFiles })),
  };
}

export async function savePrRoundSync(
  { store }: Deps,
  input: { taskId: number; prRound: number; sync: SyncTaskResult },
): Promise<void> {
  await store.setPrRoundSync(input.taskId, input.prRound, prRoundSync(input.sync));
}
