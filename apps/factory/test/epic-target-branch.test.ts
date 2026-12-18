import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPipeline } from './helpers/defaults';
import { originRef } from '../src/git/mirror';
import { openEpicPr, startEpic, syncEpic } from '../src/temporal/epic';
import { taskRow } from './helpers/typed-fakes';

const syncWithBase = vi.hoisted(() => vi.fn());
vi.mock('../src/temporal/sync', () => ({ syncWithBase }));

const PLAN = { stories: [{ key: 'a', title: 'A', body: '', acceptance: [], dependsOn: [], areas: [] }] };

function setup(opts: { targetBranch?: string | null; withBranch?: string; missing?: string[] }) {
  const missing = opts.missing ?? [];
  const mirror = {
    fetch: vi.fn(async (s: { repo: string }) => ({
      defaultBranch: 'master',
      baseSha: `default-${s.repo}`,
    })),
    fetchBranch: vi.fn(async (s: { repo: string }, b: string) =>
      b.startsWith('factory/epic') || missing.includes(b) ? null : `sha-${s.repo}-${b}`,
    ),
    setBranch: vi.fn(async () => {}),
    createBranch: vi.fn(async () => {}),
    tip: vi.fn(async () => 'tip'),
    commitFile: vi.fn(async (_r: string, _o: object) => 'commit'),
    push: vi.fn(async () => 'pushed'),
    log: vi.fn(async (_r: string, _a: string, _b: string) => [{ sha: 'c1' }]),
  };
  const store = {
    getTask: async () =>
      taskRow({ id: 1, kind: 'epic', repo: 'o/a', issueKey: '5', targetBranch: opts.targetBranch ?? null }),
    getSpecVersion: async () => ({ content: 'plan', plan: PLAN }),
    getTaskExtra: async () => ({ pipeline: defaultPipeline('simulated'), approvedSpec: { version: 1 } }),
    setTaskBranch: vi.fn(async () => {}),
    setTaskRepoBranch: vi.fn(async () => {}),
    setApprovedSpec: vi.fn(async () => {}),
    setPushedSha: vi.fn(async () => {}),
    setBaseBranch: vi.fn(async () => {}),
    upsertStories: vi.fn(async () => []),
    listStories: vi.fn(async () => []),
    removeStory: vi.fn(async () => {}),
    setTaskPr: vi.fn(async () => {}),
    setTaskRepoPr: vi.fn(async () => {}),
    setStatusLabel: vi.fn(async () => {}),
  };
  const codeHost = {
    write: true,
    withWrite: () => codeHost,
    upsertPullRequest: vi.fn(async (s: { repo: string }, _o: { base: string }) => ({
      number: 7,
      url: `u-${s.repo}`,
      created: true,
    })),
  };
  const deps = {
    config: {
      agent: 'a',
      gitAuthor: { name: 'F', email: 'f@e.com' },
      epicPlan: { maxStories: 30 },
      publicUrl: 'http://x',
      repositories: [
        {
          repo: 'o/a',
          with: opts.withBranch ? [{ repo: 'o/b', branch: opts.withBranch }] : [],
        },
      ],
    },
    agents: { a: { usesRepository: true } },
    store,
    mirror,
    codeHost,
    tracker: { withWrite: () => ({}), setStatus: vi.fn(async () => {}), comment: vi.fn(async () => {}) },
  };
  return { deps: deps as never, mirror, store, codeHost };
}

beforeEach(() => syncWithBase.mockReset());

describe('startEpic with a target branch', () => {
  it('R1: creates the epic branch from the target branch; the plan commit uses it as baseRef', async () => {
    const { deps, mirror } = setup({ targetBranch: 'de-master' });
    await startEpic(deps, { taskId: 1, version: 1 });
    expect(mirror.createBranch).toHaveBeenCalledWith('o/a', 'factory/epic-5', originRef('de-master'));
    expect(mirror.commitFile.mock.calls[0]?.[1]).toMatchObject({ baseRef: originRef('de-master') });
  });

  it('R1: with no target branch uses the default branch', async () => {
    const { deps, mirror } = setup({});
    await startEpic(deps, { taskId: 1, version: 1 });
    expect(mirror.createBranch).toHaveBeenCalledWith('o/a', 'factory/epic-5', originRef('master'));
    expect(mirror.commitFile.mock.calls[0]?.[1]).toMatchObject({ baseRef: originRef('master') });
  });

  it('R10: a "with" repository starts from its configured branch', async () => {
    const { deps, mirror } = setup({ targetBranch: 'de-master', withBranch: 'develop' });
    await startEpic(deps, { taskId: 1, version: 1 });
    expect(mirror.createBranch).toHaveBeenCalledWith('o/a', 'factory/epic-5', originRef('de-master'));
    expect(mirror.createBranch).toHaveBeenCalledWith('o/b', 'factory/epic-5', originRef('develop'));
  });

  it('R2: a missing target branch gives a non-retryable error', async () => {
    const { deps } = setup({ targetBranch: 'gone', missing: ['gone'] });
    await expect(startEpic(deps, { taskId: 1, version: 1 })).rejects.toMatchObject({
      nonRetryable: true,
      message: 'The branch gone of o/a does not exist.',
    });
  });
});

describe('syncEpic with a target branch', () => {
  const input = { taskId: 1, step: {} as never, check: null, round: 0, prRound: 0 };

  it('R2: gives the target branch and its sha to the sync', async () => {
    syncWithBase.mockResolvedValue({ result: 'up_to_date', note: '', repos: [], tips: {}, check: null });
    const { deps } = setup({ targetBranch: 'de-master', withBranch: 'develop' });
    (deps as { mirror: { fetchBranch: unknown } }).mirror.fetchBranch = vi.fn(
      async (s: { repo: string }, b: string) => `sha-${s.repo}-${b}`,
    );
    await syncEpic(deps, input);
    const targets = syncWithBase.mock.calls[0]?.[2].targets;
    expect(targets[0].base).toEqual({
      baseBranch: 'de-master',
      baseSha: 'sha-o/a-de-master',
      defaultBranch: 'de-master',
    });
    expect(targets[1].base).toMatchObject({ baseBranch: 'develop', baseSha: 'sha-o/b-develop' });
  });

  it('R2: a missing target branch gives a non-retryable error', async () => {
    const { deps } = setup({ targetBranch: 'gone', missing: ['gone'] });
    await expect(syncEpic(deps, input)).rejects.toMatchObject({ nonRetryable: true });
  });
});

describe('openEpicPr with a target branch', () => {
  const open = (o: Parameters<typeof setup>[0]) => {
    const s = setup(o);
    (s.deps as { mirror: { fetchBranch: unknown } }).mirror.fetchBranch = vi.fn(
      async (st: { repo: string }, b: string) => `sha-${st.repo}-${b}`,
    );
    return s;
  };

  it('R3: the PR base is the target branch; the log compares with it', async () => {
    const { deps, mirror, codeHost } = open({ targetBranch: 'de-master' });
    await openEpicPr(deps, { taskId: 1, prRound: 0 });
    expect(mirror.log).toHaveBeenCalledWith('o/a', originRef('de-master'), 'factory/epic-5');
    expect(codeHost.upsertPullRequest.mock.calls[0]?.[1]).toMatchObject({ base: 'de-master' });
  });

  it('R3: with no target branch the base is the default branch', async () => {
    const { deps, codeHost } = open({});
    await openEpicPr(deps, { taskId: 1, prRound: 0 });
    expect(codeHost.upsertPullRequest.mock.calls[0]?.[1]).toMatchObject({ base: 'master' });
  });

  it('R10: the PR of a "with" repository uses its configured branch', async () => {
    const { deps, mirror, codeHost } = open({ targetBranch: 'de-master', withBranch: 'develop' });
    await openEpicPr(deps, { taskId: 1, prRound: 0 });
    expect(mirror.log).toHaveBeenCalledWith('o/b', originRef('develop'), 'factory/epic-5');
    const bases = codeHost.upsertPullRequest.mock.calls.map((c) => [c[0].repo, c[1].base]);
    expect(bases).toEqual([
      ['o/a', 'de-master'],
      ['o/b', 'develop'],
    ]);
  });

  it('R2: a missing target branch gives a non-retryable error', async () => {
    const { deps } = setup({ targetBranch: 'gone', missing: ['gone'] });
    await expect(openEpicPr(deps, { taskId: 1, prRound: 0 })).rejects.toMatchObject({ nonRetryable: true });
  });
});
