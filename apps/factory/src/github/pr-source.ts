import type { FollowedPr, Task } from '../domain/task';
import type { AuthorsMode } from '../config';
import type { NewPrRound } from '../domain/pr';
import type { GitHubClient } from './client';
import { type PrReview, type PullRequestEnd, type RepoSettings, type ReviewThread, trustedAuthor } from './github';

export interface PullRequestSource {
  watch(
    repo: RepoSettings,
    pr: FollowedPr,
  ): Promise<{ end: PullRequestEnd; reviews: () => Promise<PrReview[]> } | null>;
  round(repo: RepoSettings, task: Task, reviewIds: number[]): Promise<NewPrRound>;
}

const FACTORY_PREFIX = 'AI Factory:';

export function roundFromThreads(
  authors: AuthorsMode,
  reviews: NewPrRound['reviews'],
  threads: ReviewThread[],
): NewPrRound['comments'] {
  const ids = new Set(reviews.map((r) => r.id));
  const trusted = (c: ReviewThread['comments'][number]) => trustedAuthor(authors, c.association, undefined);
  return threads.flatMap((t) => {
    const [first, ...rest] = t.comments;
    if (t.resolved || !first || !trusted(first)) return [];
    const replies = rest.filter((c) => trusted(c) || (c.bot && c.body.startsWith(FACTORY_PREFIX)));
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

type GitHubPullRequests = Pick<GitHubClient, 'pullRequestEnd' | 'listReviews' | 'reviewThreads'>;

const numberOf = (pr: { prNumber: number | null }): number => {
  if (pr.prNumber === null) throw new Error('The GitHub source needs a PR number.');
  return pr.prNumber;
};

export class GitHubPullRequestSource implements PullRequestSource {
  constructor(private readonly github: GitHubPullRequests) {}

  async watch(repo: RepoSettings, pr: FollowedPr) {
    const number = numberOf(pr);
    const end = await this.github.pullRequestEnd(repo, number);
    return { end, reviews: () => this.github.listReviews(repo, number) };
  }

  async round(repo: RepoSettings, task: Task, reviewIds: number[]): Promise<NewPrRound> {
    const number = numberOf(task);
    const wanted = new Set(reviewIds);
    const reviews = (await this.github.listReviews(repo, number))
      .filter((r) => wanted.has(r.id))
      .map((r) => ({ id: r.id, author: r.author, body: r.body, url: r.url, submittedAt: r.submittedAt }));
    const threads = await this.github.reviewThreads(repo, number);
    return { reviews, comments: roundFromThreads(repo.authors, reviews, threads) };
  }
}

export function selectPullRequestSource(simulated: PullRequestSource, github: PullRequestSource): PullRequestSource {
  return {
    watch: (repo, pr) => (pr.prNumber === null ? simulated : github).watch(repo, pr),
    round: (repo, task, reviewIds) => (task.prNumber === null ? simulated : github).round(repo, task, reviewIds),
  };
}
