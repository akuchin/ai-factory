import type { NewPrRound } from '../domain/pr';

export const SIMULATED_REVIEW_ID = 1;

const PR_MARKERS = /sim:(prreview|prspec|prreply)\b/;

/**
 * sim:prreview, sim:prspec, sim:prreply: a task with a simulated PR gets one "Request changes" review.
 * The factory then does one PR round, as for a real review.
 */
export function simulatedReviewIds(issueBody: string, prReviewId: number | null): number[] {
  return PR_MARKERS.test(issueBody) && prReviewId === null ? [SIMULATED_REVIEW_ID] : [];
}

/**
 * sim:prreview: a rename, a test, and a question. The triage gives the route "code".
 * sim:prspec: a remark about the approach. The triage gives the route "spec".
 * sim:prreply: only a question. The triage gives the route "reply".
 */
export function simulatedPrRound(issueBody: string): NewPrRound {
  const kind = PR_MARKERS.exec(issueBody)?.[1] ?? 'prreview';
  const thread = (id: number, line: number, body: string) => ({
    id,
    reviewId: SIMULATED_REVIEW_ID,
    path: 'src/index.ts',
    line,
    author: 'reviewer',
    body,
    earlier: false,
  });
  const question = thread(102, 30, 'Why is this check necessary?');
  const review = (body: string) => ({
    id: SIMULATED_REVIEW_ID,
    author: 'reviewer',
    body: `Simulated review (sim:${kind}): ${body}`,
    url: null,
    submittedAt: null,
  });
  if (kind === 'prspec') {
    return {
      reviews: [review('the approach is wrong.')],
      comments: [thread(103, 5, 'The approach is wrong: parse the file as a stream, not in memory.'), question],
    };
  }
  if (kind === 'prreply') return { reviews: [review('one question.')], comments: [question] };
  return {
    reviews: [review('rename the helper and add a test for an empty input.')],
    comments: [thread(101, 12, 'Rename `helper` to `parseInput`.'), question],
  };
}
