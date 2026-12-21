import { describe, expect, it, vi } from 'vitest';
import { branchPatternMatches } from '../src/domain/branches';
import { baseOf } from '../src/temporal/deps';
import { createFixStory, createSyncStory } from '../src/temporal/epic';
import { taskRow } from './helpers/typed-fakes';
import { branchLabelPrefix, parseConfigText } from '../src/config';

describe('branchPatternMatches', () => {
  it('R3: matches the full name; * matches any text', () => {
    expect(branchPatternMatches(['*-master'], 'de-master')).toBe(true);
    expect(branchPatternMatches(['*-master'], 'master2')).toBe(false);
    expect(branchPatternMatches(['*-master'], '-master')).toBe(true);
    expect(branchPatternMatches(['*'], 'a/b')).toBe(true);
    expect(branchPatternMatches(['master'], 'master')).toBe(true);
    expect(branchPatternMatches(['master'], 'xmaster')).toBe(false);
    expect(branchPatternMatches(['rel.1'], 'relx1')).toBe(false);
    expect(branchPatternMatches([], 'master')).toBe(false);
  });
});

describe('baseOf with a target branch', () => {
  const mirror = (exists = true) =>
    ({
      fetch: vi.fn(async () => ({ defaultBranch: 'master', baseSha: 'd' })),
      fetchBranch: vi.fn(async (_m: unknown, b: string) => (exists ? `sha-${b}` : null)),
    }) as unknown as Parameters<typeof baseOf>[0];
  const main = { repo: 'o/a' } as never;
  const other = { repo: 'o/b' } as never;

  it('R11: baseBranch first, then targetBranch, then the default branch', async () => {
    const both = taskRow({ repo: 'o/a', baseBranch: 'epic', targetBranch: 'de-master' });
    expect((await baseOf(mirror(), main, both)).baseBranch).toBe('epic');
    expect(await baseOf(mirror(), main, taskRow({ repo: 'o/a', targetBranch: 'de-master' }))).toEqual({
      baseBranch: 'de-master',
      baseSha: 'sha-de-master',
      defaultBranch: 'master',
    });
    expect((await baseOf(mirror(), main, taskRow({ repo: 'o/a' }))).baseBranch).toBe('master');
  });

  it('R8: a "with" repository uses its configured branch, then the default branch', async () => {
    const t = taskRow({ repo: 'o/a', targetBranch: 'de-master' });
    const withBranch = { repo: 'o/b', branch: 'develop' } as never;
    expect(await baseOf(mirror(), withBranch, t)).toEqual({
      baseBranch: 'develop',
      baseSha: 'sha-develop',
      defaultBranch: 'master',
    });
    expect((await baseOf(mirror(), withBranch, taskRow({ repo: 'o/a', baseBranch: 'epic' }))).baseBranch).toBe('epic');
  });

  it('R11: a missing branch of a "with" repository names the repository and the branch', async () => {
    await expect(
      baseOf(mirror(false), { repo: 'o/b', branch: 'develop' } as never, taskRow({ repo: 'o/a' })),
    ).rejects.toMatchObject({
      nonRetryable: true,
      message: 'The branch develop of o/b does not exist.',
    });
  });

  it('R11: a "with" repository ignores targetBranch', async () => {
    expect((await baseOf(mirror(), other, taskRow({ repo: 'o/a', targetBranch: 'de-master' }))).baseBranch).toBe(
      'master',
    );
  });

  it('R11: a missing branch gives a non-retryable error with the repository and the branch', async () => {
    await expect(baseOf(mirror(false), main, taskRow({ repo: 'o/a', targetBranch: 'gone' }))).rejects.toMatchObject({
      nonRetryable: true,
      message: expect.stringMatching(/gone.*o\/a/),
    });
  });
});

describe('the settings of the target branch', () => {
  const env = { FACTORY_DATABASE_URL: 'postgres://x', ONE_TOKEN: 't' };
  const text = (repo: string, global = '') => `
publicUrl: http://localhost:8080
gitAuthor: { name: F, email: f@example.com }
${global}
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN${repo} }
`;

  it('R1: has the defaults', () => {
    const r = parseConfigText(text(''), env);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.config.github.branchLabelPrefix).toBe('base:');
    expect(r.config.repositories[0]?.branches).toEqual([]);
  });

  it('R2: names the key of an empty value', () => {
    const keys = (repo: string, global = '') => {
      const r = parseConfigText(text(repo, global), env);
      return r.ok ? [] : r.errors.map((e) => e.key);
    };
    expect(keys(', branches: [master, ""]')).toEqual(['repositories.0.branches.1']);
    expect(keys(', github: { branchLabelPrefix: "" }')).toEqual(['repositories.0.github.branchLabelPrefix']);
    expect(keys('', 'github: { branchLabelPrefix: "" }')).toEqual(['github.branchLabelPrefix']);
    expect(keys(', jira: { site: s, project: P, branchField: "", statuses: {} }')).toContain(
      'repositories.0.jira.branchField',
    );
  });

  it('R4: the prefix of a repository overrides the global one', () => {
    const r = parseConfigText(text(', github: { branchLabelPrefix: "target:" }'), env);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(branchLabelPrefix(r.config, r.config.repositories[0] as never)).toBe('target:');
    expect(branchLabelPrefix(r.config, {})).toBe('base:');
  });
});

describe('the story texts of an epic with a target branch', () => {
  const setup = (exists: boolean) => {
    const upsertStories = vi.fn(async (_id: number, _s: unknown[], _o: unknown) => [
      { key: 'sync-1', taskId: 9, workflowId: 'w' },
    ]);
    const deps = {
      config: { repositories: [{ repo: 'o/a', with: [] }] },
      store: {
        getTask: async () => taskRow({ id: 1, repo: 'o/a', kind: 'epic', targetBranch: 'de-master' }),
        upsertStories,
      },
      mirror: {
        fetch: async () => ({ defaultBranch: 'master', baseSha: 'd' }),
        fetchBranch: async (_m: unknown, b: string) => (exists ? `sha-${b}` : null),
      },
    } as never;
    return { deps, upsertStories };
  };

  it('R5: the sync story names the target branch', async () => {
    const { deps, upsertStories } = setup(true);
    await createSyncStory(deps, { taskId: 1, n: 1 });
    const story = upsertStories.mock.calls[0]?.[1][0] as { title: string; body: string };
    expect(story.title).toBe('Merge de-master into the epic branch');
    expect(story.body).toContain('origin/de-master');
  });

  it('R5: the fix story names the target branch', async () => {
    const { deps, upsertStories } = setup(true);
    (deps as { store: Record<string, unknown> }).store.prReviewInput = async () => ({ reviews: [], comments: [] });
    (deps as { store: Record<string, unknown> }).store.prRoundCiFailures = async () => null;
    await createFixStory(deps, { taskId: 1, prRound: 1, conflict: 'a conflict' });
    const story = upsertStories.mock.calls[0]?.[1][0] as { body: string };
    expect(story.body).toContain('First merge the target branch: Merge origin/de-master');
  });

  const reviewRound = (ciFailures: string | null) => {
    const { deps, upsertStories } = setup(true);
    const store = (deps as { store: Record<string, unknown> }).store;
    store.prReviewInput = async () => ({
      reviews: [{ id: 1, author: 'ann', body: 'ci/cd failed', url: null, submittedAt: null }],
      comments: [],
    });
    store.prRoundCiFailures = async () => ciFailures;
    return { deps, upsertStories };
  };

  it('the fix story of a review round has the remarks and the failed CI checks of the round', async () => {
    const { deps, upsertStories } = reviewRound('## Check "CodeQL" of o/a#9: failure');
    await createFixStory(deps, { taskId: 1, prRound: 2 });
    const story = upsertStories.mock.calls[0]?.[1][0] as { title: string; body: string; acceptance: string[] };
    expect(story.title).toBe('Fix the review of the final PR, round 2');
    expect(story.body).toContain('- Review of ann: ci/cd failed');
    expect(story.body).toContain('The CI checks of the final PR also failed.');
    expect(story.body).toContain('## Check "CodeQL" of o/a#9: failure');
    expect(story.acceptance).toContain('Each failed CI check passes.');
  });

  it('the fix story of a review round with no failed CI check has only the remarks', async () => {
    const { deps, upsertStories } = reviewRound(null);
    await createFixStory(deps, { taskId: 1, prRound: 2 });
    const story = upsertStories.mock.calls[0]?.[1][0] as { body: string; acceptance: string[] };
    expect(story.body).toContain('- Review of ann: ci/cd failed');
    expect(story.body).not.toContain('CI checks');
    expect(story.acceptance).toEqual(['Each remark of the review is fixed, or the PR description tells why not.']);
  });

  it('the fix story of a CI round has only the failed CI checks', async () => {
    const { deps, upsertStories } = reviewRound('## Check "check" of o/a#9: failure');
    await createFixStory(deps, { taskId: 1, prRound: 2, ci: true });
    const story = upsertStories.mock.calls[0]?.[1][0] as { title: string; body: string };
    expect(story.title).toBe('Fix the CI checks of the final PR, round 2');
    expect(story.body).not.toContain('ci/cd failed');
  });

  it('R11: a missing target branch gives a non-retryable error', async () => {
    await expect(createSyncStory(setup(false).deps, { taskId: 1, n: 1 })).rejects.toMatchObject({
      nonRetryable: true,
      message: 'The branch de-master of o/a does not exist.',
    });
  });
});
