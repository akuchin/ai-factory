import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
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

  it('T5: commitFile on a mirror with lost objects rejects and changes no ref', async () => {
    const m = new LocalGitMirror(mkdtempSync(join(tmpdir(), 'mirror-corrupt-')), { ...process.env });
    const dir = m.path(R.repo);
    cpSync(mirror.path(R.repo), dir, { recursive: true });
    const refs = () => readdirSync(join(dir, 'refs'), { recursive: true }).sort();
    const before = refs();
    expect(before).toContain(join('heads', 'main'));
    rmSync(join(dir, 'objects'), { recursive: true });
    mkdirSync(join(dir, 'objects'));
    await expect(commit(m, 'factory/2')).rejects.toBeInstanceOf(GitError);
    expect(refs()).toEqual(before);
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

  describe('planSync', () => {
    const dir = () => mirror.path(R.repo);
    const file = (branch: string, baseRef: string, path: string, content: string) =>
      mirror.commitFile(R.repo, { branch, baseRef, path, content, message: `${branch}: ${path}`, author });
    const plan = (n: number, checkedTip?: string, message = `Merge main into factory/${n}`) =>
      mirror.planSync(R.repo, {
        baseRef: `refs/remotes/origin/main-${n}`,
        branch: `factory/${n}`,
        message,
        author,
        checkedTip,
      });
    const commits = () => g(dir(), 'rev-list', '--all', '--count');

    it('the base is in the branch: the checked tip gives up_to_date, another tip gives unchecked', async () => {
      const b = await file('main-20', 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-20', b);
      const tip = await file('factory/20', 'refs/remotes/origin/main-20', 'task.txt', 't\n');
      const before = commits();
      expect(await plan(20, tip)).toEqual({ result: 'up_to_date', base: b, tip });
      expect(await plan(20)).toEqual({ result: 'unchecked', base: b, tip });
      expect(await plan(20, '0'.repeat(40))).toEqual({ result: 'unchecked', base: b, tip });
      expect(commits()).toBe(before);
    });

    it('a new base gives a merge with two parents; the plan moves no ref and does not read a message', async () => {
      const tip = await file('factory/21', 'refs/remotes/origin/main', 'task.txt', 't\n');
      const b = await file('main-21', 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-21', b);
      const r = await plan(21);
      if (r.result !== 'merged') throw new Error(r.result);
      expect(await mirror.tip(R.repo, 'factory/21')).toBe(tip);
      expect(g(dir(), 'rev-list', '--parents', '-n', '1', r.sha).split(' ').slice(1)).toEqual([tip, b]);
      expect(g(dir(), 'ls-tree', '--name-only', r.sha).split('\n')).toEqual(['base.txt', 'task.txt']);
      expect(g(dir(), 'log', '-1', '--format=%an <%ae> %cn <%ce>', r.sha)).toBe('T <t@example.com> T <t@example.com>');

      await mirror.moveBranch(R.repo, 'factory/21', r.sha, tip);
      const other = await plan(21, undefined, 'Another message');
      expect(other).toEqual({ result: 'unchecked', base: b, tip: r.sha });
      expect(await plan(21, r.sha)).toEqual({ result: 'up_to_date', base: b, tip: r.sha });
    });

    it('moveBranch fails when the old tip is wrong', async () => {
      const tip = await file('factory/24', 'refs/remotes/origin/main', 'task.txt', 't\n');
      await expect(mirror.moveBranch(R.repo, 'factory/24', tip, '1'.repeat(40))).rejects.toThrow();
      expect(await mirror.tip(R.repo, 'factory/24')).toBe(tip);
    });

    it('a conflict gives the files and does not move the ref', async () => {
      const tip = await file('factory/22', 'refs/remotes/origin/main', 'same.txt', 'task\n');
      const b = await file('main-22', 'refs/remotes/origin/main', 'same.txt', 'base\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-22', b);
      expect(await plan(22)).toEqual({ result: 'conflict', files: ['same.txt'], base: b, tip });
      expect(await mirror.tip(R.repo, 'factory/22')).toBe(tip);
    });
  });

  describe('takeRemoteMerges', () => {
    const dir = () => mirror.path(R.repo);
    const file = (branch: string, baseRef: string, path: string, content: string) =>
      mirror.commitFile(R.repo, { branch, baseRef, path, content, message: `${branch}: ${path}`, author });
    const take = (n: number, pushed: string | null) =>
      mirror.takeRemoteMerges(R.repo, {
        branch: `factory/${n}`,
        remoteRef: `refs/remotes/origin/factory/${n}`,
        pushed,
        baseRef: `refs/remotes/origin/main-${n}`,
        message: `Merge origin into factory/${n}`,
        author,
      });
    async function setup(n: number) {
      const pushed = await file(`factory/${n}`, 'refs/remotes/origin/main', 'task.txt', 't\n');
      const b = await file(`main-${n}`, 'refs/remotes/origin/main', 'base.txt', 'b\n');
      g(dir(), 'update-ref', `refs/remotes/origin/main-${n}`, b);
      const tree = g(dir(), 'merge-tree', '--write-tree', pushed, b);
      const remote = g(
        dir(),
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@example.com',
        'commit-tree',
        tree,
        '-p',
        pushed,
        '-p',
        b,
        '-m',
        'Merge branch main into task',
      );
      g(dir(), 'update-ref', `refs/remotes/origin/factory/${n}`, remote);
      return { pushed, b, remote };
    }

    it('a merge of the base on GitHub: the mirror at the pushed tip moves to it', async () => {
      const { pushed, remote } = await setup(30);
      expect(await take(30, pushed)).toEqual({ result: 'moved' });
      expect(await mirror.tip(R.repo, 'factory/30')).toBe(remote);
      expect(await take(30, pushed)).toEqual({ result: 'none' });
    });

    it('local commits and a remote merge: the mirror makes a merge commit', async () => {
      const { pushed, remote } = await setup(31);
      const local = await file('factory/31', 'refs/remotes/origin/main', 'local.txt', 'l\n');
      expect(await take(31, pushed)).toEqual({ result: 'merged' });
      const tip = (await mirror.tip(R.repo, 'factory/31')) ?? '';
      expect(g(dir(), 'rev-list', '--parents', '-n', '1', tip).split(' ').slice(1)).toEqual([local, remote]);
    });

    it('a normal commit of a person is foreign', async () => {
      const pushed = await file('factory/32', 'refs/remotes/origin/main', 'task.txt', 't\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/main-32', pushed);
      const person = await file('person-32', 'refs/heads/factory/32', 'p.txt', 'p\n');
      g(dir(), 'update-ref', 'refs/remotes/origin/factory/32', person);
      expect(await take(32, pushed)).toEqual({ result: 'foreign' });
      expect(await mirror.tip(R.repo, 'factory/32')).toBe(pushed);
    });

    it('no pushed sha or the same tip: none', async () => {
      const { pushed } = await setup(33);
      expect(await take(33, null)).toEqual({ result: 'none' });
      g(dir(), 'update-ref', 'refs/remotes/origin/factory/33', pushed);
      expect(await take(33, pushed)).toEqual({ result: 'none' });
    });
  });
});
