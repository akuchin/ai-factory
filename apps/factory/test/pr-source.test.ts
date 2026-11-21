import { describe, expect, it, vi } from 'vitest';
import { selectPullRequestSource } from '../src/github/pr-source';
import { SimulatedPullRequestSource } from '../src/github/simulated-pr';
import { taskRow } from './helpers/typed-fakes';

const repo = { repo: 'o/a' } as never;
const followed = (o: object) =>
  ({ taskId: 1, state: 'pr_ready', prNumber: null, prReviewId: null, baseBranch: null, ...o }) as never;

describe('selectPullRequestSource', () => {
  const make = () => {
    const call = (name: string) => vi.fn(async () => ({ name }) as never);
    const sim = { watch: call('sim'), round: call('sim') };
    const gh = { watch: call('gh'), round: call('gh') };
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
