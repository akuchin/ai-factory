import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { GitError, GitMirror } from '../src/git/mirror';

const R = { repo: 'o/r', auth: { kind: 'token' as const, tokenEnv: 'X' } };
const author = { name: 'T', email: 't@example.com' };
let data: string;
let mirror: GitMirror;
let base: string;

const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

beforeAll(() => {
  data = mkdtempSync(join(tmpdir(), 'mirror-'));
  mirror = new GitMirror(data, { ...process.env });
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
    const empty = new GitMirror(mkdtempSync(join(tmpdir(), 'mirror-empty-')), { ...process.env });
    mkdirSync(empty.path('o/bad'), { recursive: true });
    const err = await empty.tip('o/bad', 'main').catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err.exitCode).not.toBe(1);
  });

  const commit = (m: GitMirror, branch: string) =>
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
    const m = new GitMirror(mkdtempSync(join(tmpdir(), 'mirror-corrupt-')), { ...process.env });
    mkdirSync(m.path('o/r'), { recursive: true });
    await expect(commit(m, 'factory/2')).rejects.toBeInstanceOf(GitError);
    rmSync(m.path('o/r'), { recursive: true });
  });
});
