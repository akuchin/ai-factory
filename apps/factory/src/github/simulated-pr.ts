import type { NewPrRound } from '../db/store';

export const SIMULATED_REVIEW_ID = 1;

/**
 * sim:prreview: a task with a simulated PR gets one "Request changes" review. The factory then does one PR round,
 * as for a real review.
 */
export function simulatedReviewIds(issueBody: string, prReviewId: number | null): number[] {
  return /sim:prreview/.test(issueBody) && prReviewId === null ? [SIMULATED_REVIEW_ID] : [];
}

export function simulatedPrRound(): NewPrRound {
  return {
    reviews: [
      {
        id: SIMULATED_REVIEW_ID,
        author: 'reviewer',
        body: 'Simulated review (sim:prreview): rename the helper and add a test for an empty input.',
        url: null,
        submittedAt: null,
      },
    ],
    comments: [
      {
        id: 101,
        reviewId: SIMULATED_REVIEW_ID,
        path: 'src/index.ts',
        line: 12,
        author: 'reviewer',
        body: 'Rename `helper` to `parseInput`.',
        earlier: false,
      },
      {
        id: 102,
        reviewId: SIMULATED_REVIEW_ID,
        path: 'src/index.ts',
        line: 30,
        author: 'reviewer',
        body: 'Why is this check necessary?',
        earlier: false,
      },
    ],
  };
}
