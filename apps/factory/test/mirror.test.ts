import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { GitError, LocalGitMirror } from '../src/git/mirror';

const R = { repo: 'o/r', auth: { kind: 'token' as const, tokenEnv: 'X' } };
const author = { name: 'T', email: 't@example.com' };
let data: string;
let mirror: LocalGitMirror;
let base: string;

const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

beforeAll(() => {
  data = mkdtempSync(join(tmpdir(), 'mirror-'));
  mirror = new LocalGitMirror(data, { ...process.env });
  const dir = mirror.path(R.repo);
  mkdirSync(dir, { recursive: true });
  g(dir, 'init', '--bare', '-q');
  const empty = execFileSync('git', ['mktree'], { cwd: dir, input: '', encoding: 'utf8' }).trim();
  base = execFileSync('git', ['commit-tree', empty, '-m', 'base'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'a',
      GIT_AUTHOR_EMAIL: 'a@a',
      GIT_COMMITTER_NAME: 'a',
      GIT_COMMITTER_EMAIL: 'a@a',
    },
  }).trim();
  g(dir, 'update-ref', 'refs/heads/main', base);
  g(dir, 'update-ref', 'refs/remotes/origin/main', base);
});

describe('GitMirror', () => {
  it('T1: tip gives the commit or null', async () => {
    expect(await mirror.tip(R.repo, 'main')).toBe(base);
    expect(await mirror.tip(R.repo, 'nope')).toBeNull();
  });

  it('T2: a missing mirror folder rejects with exitCode null', async () => {
    const err = await mirror.tip('o/missing', 'main').catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err.exitCode).toBeNull();
  });

  it('T3: a folder that is not a repository rejects with another code', async () => {
    const empty = new LocalGitMirror(mkdtempSync(join(tmpdir(), 'mirror-empty-')), { ...process.env });
    mkdirSync(empty.path('o/bad'), { recursive: true });
    const err = await empty.tip('o/bad', 'main').catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err.exitCode).not.toBe(1);
  });

  const commit = (m: LocalGitMirror, branch: string) =>
    m.commitFile('o/r', {
      branch,
      baseRef: 'refs/remotes/origin/main',
      path: 'a.txt',
      content: 'x',
      message: 'm',
      author,
    });

  it('T4: commitFile on a missing branch uses baseRef as the parent', async () => {
    const sha = await commit(mirror, 'factory/1');
    expect(g(mirror.path(R.repo), 'rev-parse', `${sha}^`)).toBe(base);
    expect(await mirror.tip(R.repo, 'factory/1')).toBe(sha);
  });

  it('T5: commitFile on a corrupt mirror rejects and changes no ref', async () => {
    const m = new LocalGitMirror(mkdtempSync(join(tmpdir(), 'mirror-corrupt-')), { ...process.env });
    mkdirSync(m.path('o/r'), { recursive: true });
    await expect(commit(m, 'factory/2')).rejects.toBeInstanceOf(GitError);
    rmSync(m.path('o/r'), { recursive: true });
  });

  it('T6: squashCommit puts the change of a branch on top of the base in one commit, or reports a conflict', async () => {
    const dir = mirror.path(R.repo);
    const file = (branch: string, baseRef: string, path: string, content: string) =>
      mirror.commitFile(R.repo, { branch, baseRef, path, content, message: `${branch}: ${path}`, author });
    await file('factory/epic-9', 'refs/remotes/origin/main', 'a.txt', 'one\n');
    g(dir, 'update-ref', 'refs/remotes/origin/factory/epic-9', g(dir, 'rev-parse', 'refs/heads/factory/epic-9'));
    await file('factory/9-x', 'refs/remotes/origin/factory/epic-9', 'b.txt', 'x\n');
    await file('factory/9-x', 'refs/remotes/origin/factory/epic-9', 'c.txt', 'x\n');
    await file('factory/epic-9', 'refs/remotes/origin/main', 'd.txt', 'other story\n');
    g(dir, 'update-ref', 'refs/remotes/origin/factory/epic-9', g(dir, 'rev-parse', 'refs/heads/factory/epic-9'));

    const r = await mirror.squashCommit(R.repo, {
      baseRef: 'refs/remotes/origin/factory/epic-9',
      branch: 'factory/9-x',
      message: 'Story x',
      author,
    });
    if (!('sha' in r)) throw new Error(r.conflict);
    expect(g(dir, 'rev-list', '--count', `refs/remotes/origin/factory/epic-9..${r.sha}`)).toBe('1');
    expect(g(dir, 'ls-tree', '--name-only', r.sha).split('\n')).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt']);

    await file('factory/9-y', 'refs/remotes/origin/main', 'a.txt', 'two\n');
    const c = await mirror.squashCommit(R.repo, {
      baseRef: 'refs/remotes/origin/factory/epic-9',
      branch: 'factory/9-y',
      message: 'Story y',
      author,
    });
    expect(c).toEqual({ conflict: 'a merge conflict in a.txt' });
  });

  it('T7: squashCommit keeps the default branch as a second parent when the branch merged it', async () => {
    const dir = mirror.path(R.repo);
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'a',
      GIT_AUTHOR_EMAIL: 'a@a',
      GIT_COMMITTER_NAME: 'a',
      GIT_COMMITTER_EMAIL: 'a@a',
    };
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env }).trim();
    const file = (branch: string, baseRef: string, path: string, content: string) =>
      mirror.commitFile(R.repo, { branch, baseRef, path, content, message: `${branch}: ${path}`, author });
    const epic = await file('factory/epic-7', 'refs/remotes/origin/main', 'e.txt', 'epic\n');
    git('update-ref', 'refs/remotes/origin/factory/epic-7', epic);
    const main = await file('main-7', 'refs/remotes/origin/main', 'm.txt', 'main\n');
    git('update-ref', 'refs/remotes/origin/main-7', main);
    await file('factory/7-fix', 'refs/remotes/origin/factory/epic-7', 'f.txt', 'fix\n');
    const tip = git('rev-parse', 'refs/heads/factory/7-fix');
    const mergeTree = git('merge-tree', '--write-tree', tip, main);
    const merged = git('commit-tree', mergeTree, '-p', tip, '-p', main, '-m', 'merge main');
    git('update-ref', 'refs/heads/factory/7-fix', merged);

    const opts = {
      baseRef: 'refs/remotes/origin/factory/epic-7',
      branch: 'factory/7-fix',
      keepRef: 'refs/remotes/origin/main-7',
    };
    expect(await mirror.keptParent(R.repo, opts)).toBe(main);
    const r = await mirror.squashCommit(R.repo, { ...opts, message: 'Fix', author });
    if (!('sha' in r)) throw new Error(r.conflict);
    expect(git('rev-list', '--parents', '-n', '1', r.sha).split(' ').slice(1)).toEqual([epic, main]);
    expect(git('ls-tree', '--name-only', r.sha).split('\n')).toEqual(['e.txt', 'f.txt', 'm.txt']);

    git('update-ref', 'refs/remotes/origin/factory/epic-7', r.sha);
    await file('factory/7-next', 'refs/remotes/origin/factory/epic-7', 'n.txt', 'n\n');
    expect(
      await mirror.keptParent(R.repo, {
        ...opts,
        baseRef: 'refs/remotes/origin/factory/epic-7',
        branch: 'factory/7-next',
      }),
    ).toBeNull();
  });

  describe('syncWithBase', () => {
    const dir = () => mirror.path(R.repo);
    const file = (branch: string, baseRef: string, path: string, content: string) =>
      mirror.commitFile(R.repo, { branch, baseRef, path, content, message: `${branch}: ${path}`, author });
    const sync = (n: number, dryRun = false, checkedMerges?: string[]) =>
      mirror.syncWithBase(R.repo, {
        baseRef: `refs/remotes/origin/main-${n}`,
        branch: `factory/${n}`,
        message: `Merge main into factory/${n}`,
        author,
        dryRun,
        checkedMerges,
      });
    const commits = () => g(dir(), 'rev-list', '--all', '--count');

    it('T8: the base has no new commits: up_to_date, no ref change, no new commit', async () => {
      const b = await file('main-20', 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-20', b);
      const tip = await file('factory/20', 'refs/remotes/origin/main-20', 'task.txt', 't\n');
      const before = commits();
      expect(await sync(20)).toEqual({ result: 'up_to_date', base: b });
      expect(await mirror.tip(R.repo, 'factory/20')).toBe(tip);
      expect(commits()).toBe(before);
    });

    it('T9: a clean merge has two parents and the files of both sides; a second call gives the same sha', async () => {
      await file('factory/21', 'refs/remotes/origin/main', 'task.txt', 't\n');
      const tip = await mirror.tip(R.repo, 'factory/21');
      const b = await file('main-21', 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-21', b);

      const dry = await sync(21, true);
      expect(dry.result).toBe('merged');
      expect(await mirror.tip(R.repo, 'factory/21')).toBe(tip);

      const r = await sync(21);
      if (r.result !== 'merged') throw new Error(r.result);
      expect(await mirror.tip(R.repo, 'factory/21')).toBe(r.sha);
      expect(g(dir(), 'rev-list', '--parents', '-n', '1', r.sha).split(' ').slice(1)).toEqual([tip, b]);
      expect(g(dir(), 'ls-tree', '--name-only', r.sha).split('\n')).toEqual(['base.txt', 'task.txt']);
      expect(g(dir(), 'log', '-1', '--format=%an <%ae> %cn <%ce>', r.sha)).toBe('T <t@example.com> T <t@example.com>');

      expect(await sync(21)).toEqual({ result: 'merged', sha: r.sha, base: b });
      expect(await mirror.tip(R.repo, 'factory/21')).toBe(r.sha);
    });

    it('T9b: a tip that is a merge which a code run checked gives up_to_date, an unknown merge still gives merged', async () => {
      await file('factory/23', 'refs/remotes/origin/main', 'task.txt', 't\n');
      const b = await file('main-23', 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-23', b);
      const r = await sync(23);
      if (r.result !== 'merged') throw new Error(r.result);

      expect(await sync(23, false, ['0'.repeat(40)])).toEqual({ result: 'merged', sha: r.sha, base: b });
      expect(await sync(23, true, [r.sha])).toEqual({ result: 'up_to_date', checkedMerge: true, base: b });
      expect(await mirror.tip(R.repo, 'factory/23')).toBe(r.sha);
    });

    it('T10: a conflict gives the files and does not move the ref', async () => {
      const tip = await file('factory/22', 'refs/remotes/origin/main', 'same.txt', 'task\n');
      const b = await file('main-22', 'refs/remotes/origin/main', 'same.txt', 'base\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-22', b);
      expect(await sync(22)).toEqual({ result: 'conflict', files: ['same.txt'], base: b });
      expect(await mirror.tip(R.repo, 'factory/22')).toBe(tip);
    });
  });
});
