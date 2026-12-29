import { describe, expect, it } from 'vitest';
import { conflictRoundComments, orderPullRequests, pushDecision } from '../src/domain/pr';

const push = {
  repo: 'o/a',
  branch: 'factory/1',
  overwrite: false,
  pushed: '1111111111',
  remote: '2222222222',
  taken: null as string | null,
};

describe('pushDecision', () => {
  it.each(['foreign', 'conflict'])(
    'gives a conflict for a branch with commits of another person (%s), and overwrite wins over it',
    (taken) => {
      const d = pushDecision({ ...push, taken });
      expect(d).toMatchObject({ action: 'conflict' });
      expect(d).toHaveProperty('conflict', expect.stringMatching(/o\/a: factory\/1 is at 2222222.*1111111/));
      expect(pushDecision({ ...push, taken, overwrite: true })).toEqual({ action: 'overwrite' });
    },
  );

  it('pushes with a lease on the remote branch, or on an empty text with no remote branch', () => {
    expect(pushDecision({ ...push, taken: 'merged' })).toEqual({ action: 'lease', lease: '2222222222' });
    expect(pushDecision({ ...push, pushed: null, remote: null })).toEqual({ action: 'lease', lease: '' });
  });
});

describe('orderPullRequests', () => {
  const target = (key: string | null, commits = 1) => ({ key, commits: Array(commits).fill('c') });

  it('leads with the main repository, which closes the issue', () => {
    const [extra, main] = [target('o/x'), target(null)];
    expect(orderPullRequests([extra, main])).toEqual({ lead: main, others: [extra], mainCloses: true });
  });

  it('leads with the first changed with repository when the main repository has no commit', () => {
    const [x, y] = [target('o/x'), target('o/y')];
    expect(orderPullRequests([x, y, target(null, 0)])).toEqual({ lead: x, others: [y], mainCloses: false });
  });

  it('gives no PR with no commit', () => {
    expect(orderPullRequests([target(null, 0)])).toBeNull();
  });
});

describe('conflictRoundComments', () => {
  const synced = (repo: string, conflictFiles: string[] = []) => ({
    repo,
    baseBranch: 'main',
    baseSha: 'abcdef0123',
    conflictFiles,
  });

  it('gives the PR of each repository, and none for the main one of a task with a PR only in a with repository', () => {
    const out = conflictRoundComments({
      task: { repo: 'o/a', prRepo: 'o/x', prNumber: 4 },
      withNames: ['o/x'],
      withPrs: [
        { repo: 'o/x', prNumber: 4 },
        { repo: 'o/gone', prNumber: 9 },
      ],
      synced: [synced('o/a'), synced('o/x', ['a.ts']), synced('o/gone')],
    });
    expect(out.map((c) => [c.repo, c.pr])).toEqual([
      ['o/a', null],
      ['o/x', 4],
      ['o/gone', null],
    ]);
    expect(out[1]!.body).toContain('`a.ts`');
    expect(out[0]!.body).not.toContain('a.ts');
  });

  it('gives the PR of the task to the main repository when the lead PR is there', () => {
    const task = { repo: 'o/a', prRepo: null, prNumber: 3 };
    const out = conflictRoundComments({ task, withNames: [], withPrs: [], synced: [synced('o/a')] });
    expect(out[0]!.pr).toBe(3);
  });
});
