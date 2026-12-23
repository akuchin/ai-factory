import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { GitHubTokens } from '../github/auth';
import type { GitAuthor } from '../domain/task';
import type {
  CommitFileInput,
  GitMirror as GitMirrorApi,
  KeptParentInput,
  MirrorRepo,
  RemoteMerges,
  RemoteMergesInput,
  ShallowResult,
  SquashInput,
  SyncInput,
  SyncPlan,
} from './git-mirror';
import { type ProcessResult, runProcess } from '../process';
import { packTar } from '../files/tar';
import type { FileBundle } from '../files/bundle';

async function readTree(root: string, dir = root): Promise<FileBundle> {
  const files: FileBundle = {};
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) Object.assign(files, await readTree(root, full));
    else files[relative(root, full)] = new Uint8Array(await readFile(full));
  }
  return files;
}

export const originRef = (branch: string) => `refs/remotes/origin/${branch}`;

function conflictFiles(stdout: string): string[] {
  return (stdout.split('\n\n')[0] ?? '').split('\n').slice(1).filter(Boolean);
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stdout = '',
  ) {
    super(message);
    this.name = 'GitError';
  }
}

function authorEnv(author: GitAuthor): NodeJS.ProcessEnv {
  return {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
}

export async function tipIfMirrored(mirror: GitMirrorApi, repo: string, branch: string): Promise<string | null> {
  try {
    return await mirror.tip(repo, branch);
  } catch (err) {
    // why: A mirror that was never fetched has no folder. Git then cannot start in it, and the exit code is null.
    if (err instanceof GitError && err.exitCode === null) return null;
    throw err;
  }
}

export class LocalGitMirror implements GitMirrorApi {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dataDir: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly remoteUrl: (repo: string) => string = (repo) => `https://github.com/${repo}.git`,
    private readonly tokens: GitHubTokens = new GitHubTokens(env),
  ) {}

  path(repo: string): string {
    return join(this.dataDir, 'repos', `${repo.replace('/', '__')}.git`);
  }

  private serial<T>(repo: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(repo) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(repo, next);
    return next;
  }

  private async authEnv(r: MirrorRepo): Promise<NodeJS.ProcessEnv> {
    const token = await this.tokens.token(r.repo, r.auth);
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_TERMINAL_PROMPT: '0',
      GIT_HTTP_LOW_SPEED_LIMIT: '1000',
      GIT_HTTP_LOW_SPEED_TIME: '60',
    };
  }

  private async git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, stdin?: string): Promise<string> {
    let r: ProcessResult;
    try {
      r = await runProcess('git', args, { cwd, env: { ...this.env, ...env }, stdin });
    } catch (e) {
      throw new GitError(`Cannot start git: ${(e as Error).message}`, args, null);
    }
    const out = r.stdout.toString('utf8');
    if (r.exitCode === 0) return out.trim();
    throw new GitError(`git ${args[0]} failed (exit code ${r.exitCode}): ${r.stderr.trim()}`, args, r.exitCode, out);
  }

  private async ensure(r: MirrorRepo): Promise<string> {
    const dir = this.path(r.repo);
    if (!existsSync(join(dir, 'HEAD'))) {
      mkdirSync(dir, { recursive: true });
      await this.git(dir, ['init', '--bare', '--quiet']);
      await this.git(dir, ['remote', 'add', 'origin', this.remoteUrl(r.repo)]);
    }
    return dir;
  }

  fetch(r: MirrorRepo): Promise<{ defaultBranch: string; baseSha: string }> {
    return this.serial(r.repo, async () => {
      const dir = await this.ensure(r);
      const env = await this.authEnv(r);
      const head = await this.git(dir, ['ls-remote', '--symref', 'origin', 'HEAD'], env);
      const defaultBranch = /ref: refs\/heads\/(\S+)\s+HEAD/.exec(head)?.[1];
      if (!defaultBranch) throw new Error(`Cannot find the default branch of ${r.repo}.`);
      await this.git(
        dir,
        ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${defaultBranch}:${originRef(defaultBranch)}`],
        env,
      );
      const baseSha = await this.git(dir, ['rev-parse', originRef(defaultBranch)]);
      return { defaultBranch, baseSha };
    });
  }

  fetchBranch(r: MirrorRepo, branch: string): Promise<string | null> {
    return this.serial(r.repo, async () => {
      const dir = await this.ensure(r);
      const env = await this.authEnv(r);
      const out = await this.git(dir, ['ls-remote', 'origin', `refs/heads/${branch}`], env);
      if (!out.trim()) return null;
      await this.git(
        dir,
        ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:${originRef(branch)}`],
        env,
      );
      return this.git(dir, ['rev-parse', originRef(branch)]);
    });
  }

  createBranch(repo: string, branch: string, startRef: string): Promise<string> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const found = await this.revIfExists(dir, `refs/heads/${branch}`);
      if (found) return found;
      const sha = await this.git(dir, ['rev-parse', '--verify', startRef]);
      await this.git(dir, ['update-ref', `refs/heads/${branch}`, sha, '0'.repeat(40)]);
      return sha;
    });
  }

  setBranch(repo: string, branch: string, sha: string): Promise<void> {
    return this.serial(repo, async () => {
      await this.git(this.path(repo), ['update-ref', `refs/heads/${branch}`, sha]);
    });
  }

  squashCommit(repo: string, c: SquashInput): Promise<{ sha: string } | { conflict: string }> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      const kept = c.keepRef ? await this.newMergeBase(dir, base, c.keepRef, `refs/heads/${c.branch}`) : null;
      const merged = await this.mergeTree(dir, base, `refs/heads/${c.branch}`);
      if ('conflict' in merged) {
        return { conflict: `a merge conflict in ${merged.conflict.slice(0, 5).join(', ') || 'some files'}` };
      }
      const sha = await this.commitTree(dir, merged.tree, [base, ...(kept ? [kept] : [])], c.message, c.author);
      return { sha };
    });
  }

  planSync(repo: string, c: SyncInput): Promise<SyncPlan> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      const tip = await this.git(dir, ['rev-parse', '--verify', `refs/heads/${c.branch}`]);
      if (await this.isAncestor(dir, base, tip)) {
        return { result: tip === c.checkedTip ? 'up_to_date' : 'unchecked', base, tip };
      }
      const merge = await this.mergeCommit(dir, tip, base, c.message, c.author);
      return 'conflict' in merge
        ? { result: 'conflict', files: merge.conflict, base, tip }
        : { result: 'merged', sha: merge.sha, base, tip };
    });
  }

  moveBranch(repo: string, branch: string, sha: string, oldTip: string): Promise<void> {
    return this.serial(repo, async () => {
      await this.git(this.path(repo), ['update-ref', `refs/heads/${branch}`, sha, oldTip]);
    });
  }

  takeRemoteMerges(repo: string, c: RemoteMergesInput): Promise<RemoteMerges> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const remote = await this.revIfExists(dir, c.remoteRef);
      const { pushed } = c;
      if (!remote || !pushed || remote === pushed) return { result: 'none' };
      const known = await this.revIfExists(dir, `${pushed}^{commit}`);
      if (!known || !(await this.isAncestor(dir, pushed, remote))) return { result: 'foreign' };
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      const listed = await this.git(dir, ['rev-list', '--parents', remote, `^${pushed}`, `^${base}`]);
      for (const line of listed.split('\n').filter(Boolean)) {
        const parents = line.split(' ').slice(1);
        const second = parents[1];
        if (parents.length !== 2 || !second || !(await this.isAncestor(dir, second, base)))
          return { result: 'foreign' };
      }
      const ref = `refs/heads/${c.branch}`;
      const tip = await this.git(dir, ['rev-parse', '--verify', ref]);
      if (await this.isAncestor(dir, remote, tip)) return { result: 'none' };
      if (tip === pushed) {
        await this.git(dir, ['update-ref', ref, remote, tip]);
        return { result: 'moved' };
      }
      if (!(await this.isAncestor(dir, pushed, tip))) return { result: 'foreign' };
      const merge = await this.mergeCommit(dir, tip, remote, c.message, c.author);
      if ('conflict' in merge) return { result: 'conflict', files: merge.conflict };
      await this.git(dir, ['update-ref', ref, merge.sha, tip]);
      return { result: 'merged' };
    });
  }

  private async mergeTree(dir: string, a: string, b: string): Promise<{ tree: string } | { conflict: string[] }> {
    try {
      const out = await this.git(dir, ['merge-tree', '--write-tree', '--name-only', a, b]);
      return { tree: out.split('\n')[0] ?? '' };
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return { conflict: conflictFiles(err.stdout) };
      throw err;
    }
  }

  private commitTree(dir: string, tree: string, parents: string[], message: string, author: GitAuthor) {
    const args = ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'];
    return this.git(dir, args, authorEnv(author), `${message}\n`);
  }

  private async mergeCommit(
    dir: string,
    tip: string,
    other: string,
    message: string,
    author: GitAuthor,
  ): Promise<{ sha: string } | { conflict: string[] }> {
    const merged = await this.mergeTree(dir, tip, other);
    if ('conflict' in merged) return merged;
    return { sha: await this.commitTree(dir, merged.tree, [tip, other], message, author) };
  }

  private async gitOrNull(dir: string, args: string[]): Promise<string | null> {
    try {
      return await this.git(dir, args);
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null;
      throw err;
    }
  }

  private async isAncestor(dir: string, a: string, b: string): Promise<boolean> {
    return (await this.gitOrNull(dir, ['merge-base', '--is-ancestor', a, b])) !== null;
  }

  contains(repo: string, ancestorRef: string, branch: string): Promise<boolean> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const ancestor = await this.git(dir, ['rev-parse', '--verify', ancestorRef]);
      return this.isAncestor(dir, ancestor, `refs/heads/${branch}`);
    });
  }

  keptParent(repo: string, c: KeptParentInput): Promise<string | null> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      return this.newMergeBase(dir, base, c.keepRef, `refs/heads/${c.branch}`);
    });
  }

  private async newMergeBase(dir: string, base: string, keepRef: string, branch: string): Promise<string | null> {
    const mb = await this.gitOrNull(dir, ['merge-base', keepRef, branch]);
    return mb === null || (await this.isAncestor(dir, mb, base)) ? null : mb;
  }

  tip(repo: string, branch: string): Promise<string | null> {
    return this.serial(repo, async () => {
      return this.revIfExists(this.path(repo), `refs/heads/${branch}`);
    });
  }

  private revIfExists(dir: string, ref: string): Promise<string | null> {
    return this.gitOrNull(dir, ['rev-parse', '--verify', '--quiet', ref]);
  }

  bundle(repo: string, refs: string[]): Promise<Uint8Array> {
    return this.serial(repo, () => this.createBundle(this.path(repo), refs));
  }

  private async createBundle(dir: string, refs: string[]): Promise<Uint8Array> {
    const file = join(dir, `tmp-${randomUUID()}.bundle`);
    try {
      await this.git(dir, ['bundle', 'create', '--quiet', file, ...refs]);
      return new Uint8Array(await readFile(file));
    } finally {
      await rm(file, { force: true });
    }
  }

  shallowRepository(repo: string, refs: string[], extraCommits: string[] = []): Promise<ShallowResult> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const full = async (reason: string): Promise<ShallowResult> => ({
        kind: 'full',
        bundle: await this.createBundle(dir, refs),
        reason,
      });
      const tips = await Promise.all(refs.map((r) => this.git(dir, ['rev-parse', '--verify', `${r}^{commit}`])));
      const known: string[] = [];
      for (const sha of extraCommits) if (await this.revIfExists(dir, `${sha}^{commit}`)) known.push(sha);
      const root = await this.gitOrNull(dir, ['merge-base', '--octopus', ...tips, ...known]);
      if (root === null) return full('no common commit of the refs');
      const depths = await Promise.all(
        refs.map(async (r) => ({
          ref: r,
          depth: Number(await this.git(dir, ['rev-list', '--count', `${root}..${r}`])) + 1,
          all: Number(await this.git(dir, ['rev-list', '--count', r])),
        })),
      );
      if (depths.every((d) => d.depth >= d.all)) return full('the short history is not smaller');
      const temp = join(dir, `tmp-${randomUUID()}.shallow`);
      try {
        await this.git(dir, ['init', '--bare', '--quiet', '--template=', temp]);
        for (const d of depths)
          await this.git(temp, [
            '-c',
            'fetch.unpackLimit=1',
            'fetch',
            // why: The background maintenance of git repacks the repository and rewrites its shallow file.
            // The next fetch then stops, or the tar gets a half of the change.
            '--no-auto-maintenance',
            '--quiet',
            '--no-tags',
            '--depth',
            String(d.depth),
            `file://${dir}`,
            `+${d.ref}:${d.ref}`,
          ]);
        await this.git(temp, ['pack-refs', '--all']);
        const commits = Number(await this.git(temp, ['rev-list', '--count', '--all']));
        return { kind: 'shallow', tar: packTar(await readTree(temp)), root, commits };
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    });
  }

  importBranch(repo: string, bundle: Uint8Array, branch: string): Promise<string> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const file = join(dir, `tmp-${randomUUID()}.bundle`);
      try {
        await writeFile(file, bundle);
        await this.git(dir, ['bundle', 'verify', '--quiet', file]);
        await this.git(dir, ['fetch', '--quiet', '--no-tags', file, `+refs/heads/${branch}:refs/heads/${branch}`]);
        return await this.git(dir, ['rev-parse', `refs/heads/${branch}`]);
      } finally {
        await rm(file, { force: true });
      }
    });
  }

  log(repo: string, base: string, branch: string): Promise<{ sha: string; subject: string }[]> {
    return this.serial(repo, async () => {
      const out = await this.git(this.path(repo), [
        'log',
        '--reverse',
        '--format=%H%x09%s',
        `${base}..refs/heads/${branch}`,
      ]);
      return out
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [sha, ...rest] = l.split('\t');
          return { sha: sha ?? '', subject: rest.join('\t') };
        });
    });
  }

  commitFile(repo: string, c: CommitFileInput): Promise<string> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const found = await this.revIfExists(dir, `refs/heads/${c.branch}`);
      const old = found ?? '';
      const parent = found ?? (await this.git(dir, ['rev-parse', '--verify', c.baseRef]));
      const index = join(dir, `tmp-${randomUUID()}.index`);
      try {
        const env = { GIT_INDEX_FILE: index };
        await this.git(dir, ['read-tree', parent], env);
        const blob = await this.git(dir, ['hash-object', '-w', '--stdin'], {}, c.content);
        await this.git(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${c.path}`], env);
        const tree = await this.git(dir, ['write-tree'], env);
        const parentTree = await this.git(dir, ['rev-parse', `${parent}^{tree}`]);
        if (tree === parentTree && old) return old;
        const commit = await this.commitTree(dir, tree, [parent], c.message, c.author);
        await this.git(dir, ['update-ref', `refs/heads/${c.branch}`, commit, old || '0'.repeat(40)]);
        return commit;
      } finally {
        await rm(index, { force: true });
      }
    });
  }

  changedFiles(repo: string, baseRef: string, branch: string): Promise<string[]> {
    return this.serial(repo, async () => {
      const out = await this.git(this.path(repo), ['diff', '--name-only', `${baseRef}...refs/heads/${branch}`]);
      return out.split('\n').filter(Boolean);
    });
  }

  push(r: MirrorRepo, branch: string, lease?: string): Promise<string> {
    return this.serial(r.repo, async () => {
      const ref = `refs/heads/${branch}`;
      const force = lease === undefined ? '--force' : `--force-with-lease=${ref}:${lease}`;
      const dir = this.path(r.repo);
      await this.git(dir, ['push', '--quiet', force, 'origin', `${ref}:${ref}`], await this.authEnv(r));
      return this.git(dir, ['rev-parse', ref]);
    });
  }

  pushCommit(r: MirrorRepo, branch: string, sha: string, lease: string): Promise<void> {
    return this.serial(r.repo, async () => {
      const ref = `refs/heads/${branch}`;
      const dir = this.path(r.repo);
      await this.git(
        dir,
        ['push', '--quiet', `--force-with-lease=${ref}:${lease}`, 'origin', `${sha}:${ref}`],
        await this.authEnv(r),
      );
      await this.git(dir, ['update-ref', ref, sha]);
    });
  }
}

export const GitMirror = LocalGitMirror;
