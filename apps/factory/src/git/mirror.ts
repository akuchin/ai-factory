import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type GitHubAuth, GitHubTokens } from '../github/auth';

export const originRef = (branch: string) => `refs/remotes/origin/${branch}`;

/** stdout of "git merge-tree --write-tree --name-only" with exit code 1: the tree, the files, an empty line, the messages. */
function conflictFiles(stdout: string): string[] {
  return (stdout.split('\n\n')[0] ?? '').split('\n').slice(1).filter(Boolean);
}

/** `base`: the commit of the base ref at the sync. */
export type SyncResult = { base: string } & (
  | { result: 'up_to_date' }
  | { result: 'merged'; sha: string }
  | { result: 'conflict'; files: string[] }
);

export interface MirrorRepo {
  repo: string;
  auth: GitHubAuth;
}

/** exitCode is null when git did not start. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
    /** "git merge-tree" writes the conflicts to stdout. */
    readonly stdout = '',
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * Only the factory talks to GitHub. The agent container gets no GitHub token:
 * the factory gives it a git bundle and takes its commits back as a bundle.
 *
 * Refs in the mirror:
 * - refs/remotes/origin/<default branch>: the last fetched state of GitHub.
 * - refs/heads/factory/<issue>: the task branch. It exists before the first push.
 */
export class GitMirror {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dataDir: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
    /** Tests use a local folder. */
    private readonly remoteUrl: (repo: string) => string = (repo) => `https://github.com/${repo}.git`,
    private readonly tokens: GitHubTokens = new GitHubTokens(env),
  ) {}

  path(repo: string): string {
    return join(this.dataDir, 'repos', `${repo.replace('/', '__')}.git`);
  }

  /** Git refuses two ref updates at the same time. */
  private serial<T>(repo: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(repo) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(repo, next);
    return next;
  }

  /** The token goes to Git as an HTTP header in the environment. It is not in the arguments or in a file. */
  private async authEnv(r: MirrorRepo): Promise<NodeJS.ProcessEnv> {
    const token = await this.tokens.token(r.repo, r.auth);
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_TERMINAL_PROMPT: '0',
      // Stop a fetch or a push that sends less than 1 KB/s for 60 s. A slow but live transfer continues.
      GIT_HTTP_LOW_SPEED_LIMIT: '1000',
      GIT_HTTP_LOW_SPEED_TIME: '60',
    };
  }

  private git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, stdin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd,
        env: { ...this.env, ...env },
        stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      if (stdin !== undefined) child.stdin?.end(stdin);
      let out = '';
      let err = '';
      child.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.stderr?.on('data', (c: Buffer) => (err += c.toString('utf8')));
      child.on('error', (e) => reject(new GitError(`Cannot start git: ${e.message}`, args, null)));
      child.on('close', (code) => {
        if (code === 0) resolve(out.trim());
        else reject(new GitError(`git ${args[0]} failed (exit code ${code}): ${err.trim()}`, args, code, out));
      });
    });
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

  /** A branch of GitHub that is not the default branch, for example the epic branch. null: it does not exist. */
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

  /** It does not move a branch that exists. */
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

  /** The epic branch moves on GitHub with each story merge. The mirror copy follows it before a new commit. */
  setBranch(repo: string, branch: string, sha: string): Promise<void> {
    return this.serial(repo, async () => {
      await this.git(this.path(repo), ['update-ref', `refs/heads/${branch}`, sha]);
    });
  }

  /**
   * One commit on top of the base ref with the result of a three-way merge of the branch. The mirror has no work tree,
   * so this uses "git merge-tree --write-tree" (Git 2.38 or later). It moves no ref.
   */
  squashCommit(
    repo: string,
    c: {
      baseRef: string;
      branch: string;
      message: string;
      author: { name: string; email: string };
      keepRef?: string;
    },
  ): Promise<{ sha: string } | { conflict: string }> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      const kept = c.keepRef ? await this.newMergeBase(dir, base, c.keepRef, `refs/heads/${c.branch}`) : null;
      let tree: string;
      try {
        const out = await this.git(dir, ['merge-tree', '--write-tree', '--name-only', base, `refs/heads/${c.branch}`]);
        tree = out.split('\n')[0] ?? '';
      } catch (err) {
        if (err instanceof GitError && err.exitCode === 1) {
          const files = conflictFiles(err.stdout);
          return { conflict: `a merge conflict in ${files.slice(0, 5).join(', ') || 'some files'}` };
        }
        throw err;
      }
      const who = {
        GIT_AUTHOR_NAME: c.author.name,
        GIT_AUTHOR_EMAIL: c.author.email,
        GIT_COMMITTER_NAME: c.author.name,
        GIT_COMMITTER_EMAIL: c.author.email,
      };
      const parents = ['-p', base, ...(kept ? ['-p', kept] : [])];
      const sha = await this.git(dir, ['commit-tree', tree, ...parents, '-F', '-'], who, `${c.message}\n`);
      return { sha };
    });
  }

  /**
   * Merges the base ref into the task branch with a merge commit: the old tip is the first parent, the base the second.
   * It never rebases, and it moves only refs/heads/<branch>. `dryRun` moves no ref: the caller first checks each
   * repository of the task for a conflict.
   * A tip that is already a merge commit with this message and the current base as second parent gives "merged"
   * again: a retry of the activity after the ref moved must not skip the check of the merge.
   */
  syncWithBase(
    repo: string,
    c: { baseRef: string; branch: string; message: string; author: { name: string; email: string }; dryRun?: boolean },
  ): Promise<SyncResult> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const ref = `refs/heads/${c.branch}`;
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      const tip = await this.git(dir, ['rev-parse', '--verify', ref]);
      if (await this.isAncestor(dir, base, tip)) {
        const [parents, message] = await Promise.all([
          this.git(dir, ['rev-list', '--parents', '-n', '1', tip]),
          this.git(dir, ['log', '-1', '--format=%B', tip]),
        ]);
        const ids = parents.split(' ').slice(1);
        if (ids.length === 2 && ids[1] === base && message === c.message.trim())
          return { result: 'merged', sha: tip, base };
        return { result: 'up_to_date', base };
      }
      let tree: string;
      try {
        const out = await this.git(dir, ['merge-tree', '--write-tree', '--name-only', tip, base]);
        tree = out.split('\n')[0] ?? '';
      } catch (err) {
        if (err instanceof GitError && err.exitCode === 1)
          return { result: 'conflict', files: conflictFiles(err.stdout), base };
        throw err;
      }
      const who = {
        GIT_AUTHOR_NAME: c.author.name,
        GIT_AUTHOR_EMAIL: c.author.email,
        GIT_COMMITTER_NAME: c.author.name,
        GIT_COMMITTER_EMAIL: c.author.email,
      };
      const sha = await this.git(dir, ['commit-tree', tree, '-p', tip, '-p', base, '-F', '-'], who, `${c.message}\n`);
      if (!c.dryRun) await this.git(dir, ['update-ref', ref, sha, tip]);
      return { result: 'merged', sha, base };
    });
  }

  private async isAncestor(dir: string, a: string, b: string): Promise<boolean> {
    try {
      await this.git(dir, ['merge-base', '--is-ancestor', a, b]);
      return true;
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return false;
      throw err;
    }
  }

  /**
   * The last commit of keepRef that the branch merged and the base does not have, or null. A squash of such a branch
   * must keep this commit as a second parent: with one parent, the base loses the history of keepRef, and a PR from
   * the base to keepRef has a conflict again. Example: a story of an epic merged the default branch.
   */
  keptParent(repo: string, c: { baseRef: string; branch: string; keepRef: string }): Promise<string | null> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const base = await this.git(dir, ['rev-parse', '--verify', c.baseRef]);
      return this.newMergeBase(dir, base, c.keepRef, `refs/heads/${c.branch}`);
    });
  }

  private async newMergeBase(dir: string, base: string, keepRef: string, branch: string): Promise<string | null> {
    let mb: string;
    try {
      mb = await this.git(dir, ['merge-base', keepRef, branch]);
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null;
      throw err;
    }
    try {
      await this.git(dir, ['merge-base', '--is-ancestor', mb, base]);
      return null;
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return mb;
      throw err;
    }
  }

  tip(repo: string, branch: string): Promise<string | null> {
    return this.serial(repo, async () => {
      return this.revIfExists(this.path(repo), `refs/heads/${branch}`);
    });
  }

  /** Only exit code 1 of "rev-parse --quiet" means "missing". */
  private async revIfExists(dir: string, ref: string): Promise<string | null> {
    try {
      return await this.git(dir, ['rev-parse', '--verify', '--quiet', ref]);
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null;
      throw err;
    }
  }

  /** The full history of the refs. */
  bundle(repo: string, refs: string[]): Promise<Uint8Array> {
    return this.serial(repo, async () => {
      const dir = this.path(repo);
      const file = join(dir, `tmp-${randomUUID()}.bundle`);
      try {
        await this.git(dir, ['bundle', 'create', '--quiet', file, ...refs]);
        return new Uint8Array(await readFile(file));
      } finally {
        await rm(file, { force: true });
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

  /**
   * The mirror has no work tree, so this uses Git plumbing commands.
   * If the branch does not exist, it starts from the base ref.
   */
  commitFile(
    repo: string,
    c: {
      branch: string;
      baseRef: string;
      path: string;
      content: string;
      message: string;
      author: { name: string; email: string };
    },
  ): Promise<string> {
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
        const who = {
          GIT_AUTHOR_NAME: c.author.name,
          GIT_AUTHOR_EMAIL: c.author.email,
          GIT_COMMITTER_NAME: c.author.name,
          GIT_COMMITTER_EMAIL: c.author.email,
        };
        const commit = await this.git(dir, ['commit-tree', tree, '-p', parent, '-F', '-'], who, `${c.message}\n`);
        // The old value guards against a parallel change of the branch.
        await this.git(dir, ['update-ref', `refs/heads/${c.branch}`, commit, old || '0'.repeat(40)]);
        return commit;
      } finally {
        await rm(index, { force: true });
      }
    });
  }

  /** Since the merge base with the base ref. */
  changedFiles(repo: string, baseRef: string, branch: string): Promise<string[]> {
    return this.serial(repo, async () => {
      const out = await this.git(this.path(repo), ['diff', '--name-only', `${baseRef}...refs/heads/${branch}`]);
      return out.split('\n').filter(Boolean);
    });
  }

  /** null: the branch does not exist on GitHub. */
  remoteSha(r: MirrorRepo, branch: string): Promise<string | null> {
    return this.serial(r.repo, async () => {
      const dir = await this.ensure(r);
      const out = await this.git(dir, ['ls-remote', 'origin', `refs/heads/${branch}`], await this.authEnv(r));
      return out.split(/\s+/)[0] || null;
    });
  }

  /**
   * The mirror is the source of the task branch, so the push replaces the remote branch.
   * With `lease`, Git refuses the push if the remote branch is not at this commit: a person pushed to it after the
   * factory. With no lease, the push overwrites the branch. Returns the pushed commit.
   * See "Push of the task branch" in `docs/DECISIONS.md`.
   */
  push(r: MirrorRepo, branch: string, lease?: string): Promise<string> {
    return this.serial(r.repo, async () => {
      const ref = `refs/heads/${branch}`;
      const force = lease === undefined ? '--force' : `--force-with-lease=${ref}:${lease}`;
      const dir = this.path(r.repo);
      await this.git(dir, ['push', '--quiet', force, 'origin', `${ref}:${ref}`], await this.authEnv(r));
      return this.git(dir, ['rev-parse', ref]);
    });
  }
}
