import { describe, expect, it, vi } from 'vitest';
import { GitHubPullRequestSource, selectPullRequestSource } from '../src/github/pr-source';
import { SimulatedPullRequestSource } from '../src/github/simulated-pr';
import { taskRow } from './helpers/typed-fakes';

const repo = { repo: 'o/a' } as never;
const followed = (o: object) =>
  ({ taskId: 1, state: 'pr_ready', prNumber: null, prReviewId: null, baseBranch: null, ...o }) as never;

describe('selectPullRequestSource', () => {
  const make = () => {
    const call = (name: string) => vi.fn(async () => ({ name }) as never);
    const sim = {
      watch: call('sim'),
      reviews: call('sim'),
      round: call('sim'),
      ciFailures: call('sim'),
      checks: call('sim'),
    };
    const gh = {
      watch: call('gh'),
      reviews: call('gh'),
      round: call('gh'),
      ciFailures: call('gh'),
      checks: call('gh'),
    };
    return { sim, gh, source: selectPullRequestSource(sim, gh) };
  };

  it('R8: a PR with no number goes to the simulated source, others to GitHub', async () => {
    const { sim, gh, source } = make();
    await source.watch(repo, followed({ prNumber: null }));
    await source.watch(repo, followed({ prNumber: 4 }));
    await source.round(repo, taskRow({ prNumber: null }), [1]);
    await source.round(repo, taskRow({ prNumber: 4 }), [1]);
    expect(sim.watch).toHaveBeenCalledTimes(1);
    expect(gh.watch).toHaveBeenCalledTimes(1);
    expect(sim.round).toHaveBeenCalledTimes(1);
    expect(gh.round).toHaveBeenCalledTimes(1);
  });
});

describe('SimulatedPullRequestSource', () => {
  const source = (body = '') => new SimulatedPullRequestSource({ lastIssueBody: async () => body });

  it('R8: gives null out of pr_ready', async () => {
    expect(await source().watch(repo, followed({ state: 'coding' }))).toBeNull();
  });

  it('gives an open PR with the base branch main', async () => {
    const w = await source().watch(repo, followed({}));
    expect(w?.end).toMatchObject({ open: true, mergedAt: null, mergeableState: 'clean', baseRef: 'main' });
    expect(await w?.reviews()).toEqual([]);
  });
});

describe('GitHubPullRequestSource', () => {
  const settings = (name: string) => ({ repo: name, authors: 'trusted' }) as never;
  const review = (id: number) => ({
    id,
    state: 'CHANGES_REQUESTED',
    author: 'alice',
    association: 'MEMBER',
    body: `review ${id}`,
    url: null,
    submittedAt: null,
  });
  const thread = (id: number, reviewId: number) => ({
    resolved: false,
    path: 'a.ts',
    line: 1,
    comments: [{ id, author: 'alice', association: 'MEMBER', bot: false, body: 'x', reviewId }],
  });

  it('reads the reviews and the threads of each PR of the task and marks their PR', async () => {
    const reviews: Record<string, ReturnType<typeof review>[]> = { 'o/a#7': [review(1)], 'o/x#4': [review(2)] };
    const threads: Record<string, ReturnType<typeof thread>[]> = { 'o/a#7': [], 'o/x#4': [thread(20, 2)] };
    const key = (r: { repo: string }, n: number) => `${r.repo}#${n}`;
    const source = new GitHubPullRequestSource({
      pullRequestEnd: vi.fn(),
      listReviews: async (r, n) => reviews[key(r, n)] ?? [],
      reviewThreads: async (r, n) => threads[key(r, n)] ?? [],
      listCheckRuns: vi.fn(),
      listCheckAnnotations: vi.fn(),
      actionsJob: vi.fn(),
      actionsJobLog: vi.fn(),
      combinedStatus: vi.fn(),
    });
    const round = await source.round(
      settings('o/a'),
      taskRow({ prNumber: 7 }),
      [2],
      [{ repo: settings('o/x'), number: 4 }],
    );
    expect(round.reviews).toMatchObject([{ id: 2, prRepo: 'o/x', prNumber: 4 }]);
    expect(round.comments).toMatchObject([{ id: 20, reviewId: 2, earlier: false, prRepo: 'o/x', prNumber: 4 }]);
  });
});
