import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BranchRestoreError } from '../src/git/branch-records';
import { branchBundleKey } from '../src/storage/keys';
import type { ObjectStore } from '../src/storage/object-store';
import { AUTHOR, BASE, BRANCH, branchSurvivesLossOfTheDisk, durableSetup, git, REPO_REF } from './helpers/durable';
import { memoryObjects } from './helpers/memory-objects';

const keyOf = (sha: string) => branchBundleKey('o/r', BRANCH, sha);
const failing = async () => {
  throw new Error('the database is down');
};

describe('a task branch after the loss of the disk', () => {
  it('has all its commits', async () => {
    const r = await branchSurvivesLossOfTheDisk(memoryObjects().store);
    expect(r.restored).toBe(r.expected);
    expect(r.files).toEqual(['README.md', 'a.txt', 'b.txt']);
  });

  it('keeps a sync merge', async () => {
    const s = durableSetup();
    await s.commit('a.txt');
    const c = { baseRef: BASE, branch: BRANCH, message: 'Merge main', author: AUTHOR };
    git(s.work, 'commit', '-q', '--allow-empty', '-m', 'main moves');
    git(s.work, 'push', '-q', s.origin, 'main');
    await s.mirror.fetch(REPO_REF);
    const plan = await s.mirror.planSync(REPO_REF, c);
    if (plan.result !== 'merged') throw new Error(plan.result);
    await s.mirror.moveBranch(REPO_REF, BRANCH, plan.sha, plan.tip);
    s.loseDisk();
    expect(await s.mirror.tip(REPO_REF, BRANCH)).toBe(plan.sha);
  });

  it('is restored when the base branch moved with a forced push', async () => {
    const s = durableSetup();
    const sha = await s.commit('a.txt');
    git(s.work, 'commit', '-q', '--amend', '-m', 'rewritten');
    git(s.work, 'push', '-q', '--force', s.origin, 'main');
    s.loseDisk();
    await s.mirror.fetch(REPO_REF);
    expect(await s.mirror.tip(REPO_REF, BRANCH)).toBe(sha);
  });

  it.each([
    ['with no earlier record', false],
    ['with an earlier record', true],
  ])('drops a change that was not saved and makes it again, %s', async (_, earlier) => {
    const s = durableSetup();
    const saved = earlier ? await s.commit('a.txt') : null;
    const broken = s.open({ records: { ...s.records, set: failing } });
    await expect(s.commit('b.txt', broken)).rejects.toThrow('the database is down');
    expect(s.rows.size).toBe(earlier ? 1 : 0);
    expect(await s.mirror.tip(REPO_REF, BRANCH)).toBe(saved);
    await s.commit('b.txt');
    expect(s.files()).toEqual(earlier ? ['README.md', 'a.txt', 'b.txt'] : ['README.md', 'b.txt']);
  });
});

describe('a branch that cannot be restored', () => {
  const failures: [string, (s: ReturnType<typeof durableSetup>, sha: string) => void][] = [
    ['the bundle is not in the object store', (s, sha) => void s.stored.delete(keyOf(sha))],
    [
      'the bundle in the object store is damaged',
      (s, sha) => void s.stored.set(keyOf(sha), s.stored.get(keyOf(sha))!.slice(0, -10)),
    ],
    [
      'GitHub does not have this commit',
      (s, sha) => void s.rows.set(`o/r ${BRANCH}`, { sha: sha.replace(/./g, '1'), bundleSha256: null }),
    ],
  ];

  it.each(failures)('fails with the repository, the branch, and the commit when %s', async (reason, damage) => {
    const s = durableSetup();
    damage(s, await s.commit('a.txt'));
    s.loseDisk();
    const error = await s.mirror.tip(REPO_REF, BRANCH).catch((e) => e);
    expect(error).toBeInstanceOf(BranchRestoreError);
    expect(error.message).toContain(`${BRANCH} of o/r at ${s.record().sha}: ${reason}`);
  });

  it('keeps an error of the object store as a usual error', async () => {
    const s = durableSetup();
    await s.commit('a.txt');
    s.loseDisk();
    const down: ObjectStore = { ...s.objects, get: async () => Promise.reject(new Error('the store is down')) };
    const error = await s
      .open({ objects: down })
      .tip(REPO_REF, BRANCH)
      .catch((e) => e);
    expect(error).not.toBeInstanceOf(BranchRestoreError);
    expect(error.message).toBe('the store is down');
  });

  it('fails for a branch with a head in the database, no record, and no local branch', async () => {
    const s = durableSetup({ head: () => 'abc123' });
    await expect(s.mirror.tip(REPO_REF, BRANCH)).rejects.toThrow(`${BRANCH} of o/r at abc123`);
  });
});

describe('the save of a task branch', () => {
  it('keeps one bundle and does not delete it for an equal commit', async () => {
    const s = durableSetup();
    await s.commit('a.txt');
    const sha = await s.commit('b.txt');
    await s.mirror.setBranch(REPO_REF, BRANCH, sha);
    expect([...s.stored.keys()]).toEqual([keyOf(sha)]);
  });

  it('writes no object for a branch with no own commits', async () => {
    const s = durableSetup();
    await s.mirror.fetch(REPO_REF);
    const sha = await s.mirror.createBranch(REPO_REF, BRANCH, BASE);
    expect(s.record()).toEqual({ sha, bundleSha256: null });
    expect(s.stored.size).toBe(0);
    s.loseDisk();
    expect(await s.mirror.tip(REPO_REF, BRANCH)).toBe(sha);
  });

  it('does not fail when the previous bundle cannot be deleted', async () => {
    const s = durableSetup();
    const first = await s.commit('a.txt');
    const stuck: ObjectStore = { ...s.objects, delete: async () => Promise.reject(new Error('no delete')) };
    const second = await s.commit('b.txt', s.open({ objects: stuck }));
    expect(s.record().sha).toBe(second);
    expect([...s.stored.keys()]).toEqual([keyOf(first), keyOf(second)]);
  });

  it('fails when the bundle cannot be stored, and keeps the record', async () => {
    const s = durableSetup();
    const first = await s.commit('a.txt');
    const full: ObjectStore = { ...s.objects, put: async () => Promise.reject(new Error('no space')) };
    await expect(s.commit('b.txt', s.open({ objects: full }))).rejects.toThrow('no space');
    expect(s.record().sha).toBe(first);
  });
});

describe('a commit that the mirror does not have', () => {
  it('is fetched from GitHub, so a merge that a person pushed is not foreign', async () => {
    const s = durableSetup();
    await s.commit('a.txt');
    await s.mirror.push(REPO_REF, BRANCH);
    const pushed = s.record().sha;
    const other = join(s.data, '..', 'person');
    git(s.work, 'clone', '-q', '-b', BRANCH, s.origin, other);
    writeFileSync(join(s.work, 'm.txt'), 'm\n');
    git(s.work, 'add', '-A');
    git(s.work, 'commit', '-q', '-m', 'main moves');
    git(s.work, 'push', '-q', s.origin, 'main');
    git(other, 'fetch', '-q', 'origin', 'main');
    git(other, 'merge', '-q', '--no-edit', 'origin/main');
    git(other, 'push', '-q', 'origin', BRANCH);
    s.loseDisk();
    await s.mirror.fetch(REPO_REF);
    await s.mirror.fetchBranch(REPO_REF, BRANCH);
    expect(await s.mirror.fetchCommits(REPO_REF, [pushed])).toEqual([]);
    const taken = await s.mirror.takeRemoteMerges(REPO_REF, {
      branch: BRANCH,
      remoteRef: `refs/remotes/origin/${BRANCH}`,
      pushed,
      baseRef: BASE,
      message: 'Merge',
      author: AUTHOR,
    });
    expect(taken).toEqual({ result: 'moved' });
    expect(s.files()).toContain('m.txt');
  });
});

describe('a branch from before the upgrade', () => {
  it('is saved at its first use', async () => {
    const s = durableSetup({ head: () => 'from-before' });
    const sha = await s.commit(
      'a.txt',
      s.open({ records: { ...s.records, set: async () => {}, headSha: async () => null } }),
    );
    expect(s.rows.size).toBe(0);
    expect(await s.mirror.tip(REPO_REF, BRANCH)).toBe(sha);
    expect(s.record().sha).toBe(sha);
  });
});

describe('the bundle of an agent', () => {
  it('is imported when the mirror does not have the commits that it needs', async () => {
    const s = durableSetup();
    await s.mirror.fetch(REPO_REF);
    const old = git(s.work, 'rev-parse', 'HEAD');
    git(s.work, 'commit', '-q', '--allow-empty', '-m', 'agent work');
    git(s.work, 'branch', '-f', BRANCH);
    const file = join(s.data, '..', 'agent.bundle');
    git(s.work, 'bundle', 'create', '-q', file, `refs/heads/${BRANCH}`, `^${old}`);
    const sha = git(s.work, 'rev-parse', BRANCH);
    git(s.work, 'reset', '-q', '--hard', old);
    git(s.work, 'commit', '-q', '--amend', '-m', 'main is rewritten');
    git(s.work, 'push', '-q', '--force', s.origin, 'main');
    s.loseDisk();
    await s.mirror.fetch(REPO_REF);
    expect(await s.mirror.importBranch(REPO_REF, readFileSync(file), BRANCH)).toBe(sha);
  });
});
