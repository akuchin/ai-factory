import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpicPlan } from '@ai-factory/shared';
import { activityEnv, GitEditAgent, recordingGitHub } from './helpers/activities-env';
import { runRow, taskRow } from './helpers/typed-fakes';
import { defaultPipeline } from './helpers/defaults';

const EPIC = 'factory/epic-1';
const PLAN: EpicPlan = {
  stories: [{ key: 'a', title: 'A', body: '', acceptance: [], dependsOn: [], areas: [] }],
};
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

type Env = Awaited<ReturnType<typeof activityEnv>>;
let env: Env | null = null;
afterEach(() => {
  env?.cleanup();
  env = null;
});

function commitOn(origin: string, branch: string, from = branch): string {
  const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
  const sha = git(origin, ...who, 'commit-tree', `${from}^{tree}`, '-p', from, '-m', `Change ${branch}`);
  git(origin, 'update-ref', `refs/heads/${branch}`, sha);
  return sha;
}

async function setup(o: { targetBranch?: string; withBranch?: string } = {}) {
  const { github, calls } = recordingGitHub();
  const e = await activityEnv({
    agents: { simulated: new GitEditAgent({}) },
    pipeline: defaultPipeline('simulated'),
    withRepos: o.withBranch ? [`test/extra@${o.withBranch}`] : [],
    github,
  });
  env = e;
  Object.assign(e.task, { kind: 'epic', targetBranch: o.targetBranch ?? null });
  Object.assign(e.store.spec, { getSpecVersion: async () => ({ content: '# Plan', plan: PLAN }) });
  Object.assign(e.store.stories, {
    setBaseBranch: async () => undefined,
    upsertStories: async () => [],
    listStories: async () => [],
  });
  Object.assign(e.store.prs, { setTaskRepoBranch: async () => undefined });
  return {
    e,
    main: e.origin,
    extra: e.origins.get('test/extra') ?? '',
    start: () => e.activities.startEpic({ taskId: 1, version: 1 }),
    sync: () =>
      e.activities.syncEpic({ taskId: 1, step: defaultPipeline('simulated').code, check: null, round: 0, prRound: 0 }),
    openPr: () => e.activities.openEpicPr({ taskId: 1, prRound: 0 }),
    bases: () => calls.upsertPullRequest.map((p) => [p.repo, p.base]),
    bodies: () => calls.upsertPullRequest.map((p) => p.body),
  };
}

describe('an epic with a target branch', () => {
  it.each([
    { targetBranch: 'de-master', base: 'de-master' },
    { targetBranch: undefined, base: 'main' },
  ])(
    'with the target branch $targetBranch, the plan commit starts from $base and the PR has the base $base',
    async (c) => {
      const s = await setup({ targetBranch: c.targetBranch });
      commitOn(s.main, 'de-master', 'main');
      await s.start();
      expect(git(s.main, 'rev-parse', `${EPIC}^`)).toBe(git(s.main, 'rev-parse', c.base));
      await s.openPr();
      expect(s.bases()).toEqual([['test/demo', c.base]]);
    },
  );

  it('a with repository starts from its configured branch and gets a PR to it only when it has a change', async () => {
    const s = await setup({ targetBranch: 'de-master', withBranch: 'develop' });
    commitOn(s.main, 'de-master', 'main');
    const develop = commitOn(s.extra, 'develop');
    await s.start();
    expect(git(s.extra, 'rev-parse', EPIC)).toBe(develop);
    await s.openPr();
    expect(s.bases()).toEqual([['test/demo', 'de-master']]);
    commitOn(s.extra, EPIC);
    await s.openPr();
    expect(s.bases().slice(1)).toEqual([
      ['test/demo', 'de-master'],
      ['test/extra', 'develop'],
    ]);
  });

  it('puts the evidence of the merged stories only in the first PR, in the order of the table', async () => {
    const s = await setup({ targetBranch: 'de-master', withBranch: 'develop' });
    commitOn(s.main, 'de-master', 'main');
    commitOn(s.extra, 'develop');
    await s.start();
    commitOn(s.extra, EPIC);
    const merged = new Date();
    const stories = [
      { id: 2, storyKey: 's1', prMergedAt: merged },
      { id: 3, storyKey: 'skipped', prMergedAt: merged, storySkipped: true },
      { id: 4, storyKey: 'empty', prMergedAt: merged },
      { id: 5, storyKey: 'fix-1', prMergedAt: merged },
    ].map((o) => taskRow({ kind: 'story', epicId: 1, mergedSha: o.id === 2 ? 'c0ffee' : null, ...o }));
    Object.assign(s.e.store.stories, { listStories: async () => stories });
    Object.assign(s.e.store.runs, {
      listRuns: async (id: number) =>
        id === 4 ? [] : [runRow({ role: 'code', kind: 'agent', state: 'succeeded', evidence: `proof of ${id}` })],
    });
    await s.openPr();
    const [first, second] = s.bodies();
    expect(first?.match(/### `[\w-]+`|proof of \d/g)).toEqual([
      expect.stringContaining('s1'),
      'proof of 2',
      expect.stringContaining('fix-1'),
      'proof of 5',
    ]);
    expect(second).not.toContain('## Evidence');
    expect(first).toContain('[commit](https://code.test/test/demo/commit/c0ffee)');
  });

  it('the sync merges the target branch and the configured branch of a with repository', async () => {
    const s = await setup({ targetBranch: 'de-master', withBranch: 'develop' });
    commitOn(s.main, 'de-master', 'main');
    await s.start();
    const target = commitOn(s.main, 'de-master');
    const develop = commitOn(s.extra, 'develop');
    const r = await s.sync();
    expect(r.result).toBe('merged');
    expect(r.repos.map((x) => [x.repo, x.baseBranch, x.baseSha])).toEqual([
      ['test/demo', 'de-master', target],
      ['test/extra', 'develop', develop],
    ]);
    expect(git(s.main, 'merge-base', EPIC, 'de-master')).toBe(target);
    expect(git(s.extra, 'merge-base', EPIC, 'develop')).toBe(develop);
  });

  it.each(['start', 'sync', 'openPr'] as const)(
    'a missing target branch gives a non-retryable error in %s',
    async (activity) => {
      const s = await setup({ targetBranch: 'gone' });
      await expect(s[activity]()).rejects.toMatchObject({
        nonRetryable: true,
        message: expect.stringMatching(/gone.*test\/demo/),
      });
    },
  );
});
