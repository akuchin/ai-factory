import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface MirrorRepo {
  repo: string;
  tokenEnv: string;
}

/** A failed git command. exitCode is null when git did not start. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * A bare Git repository in the data folder of the factory. One mirror for each target repository.
 *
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
    /** The address of the origin. Tests use a local folder. */
    private readonly remoteUrl: (repo: string) => string = (repo) => `https://github.com/${repo}.git`,
  ) {}

  path(repo: string): string {
    return join(this.dataDir, 'repos', `${repo.replace('/', '__')}.git`);
  }

  /** Runs the operations on one repository one after the other. Git refuses two ref updates at the same time. */
  private serial<T>(repo: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(repo) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(repo, next);
    return next;
  }

  /** The token goes to Git as an HTTP header in the environment. It is not in the arguments or in a file. */
  private authEnv(r: MirrorRepo): NodeJS.ProcessEnv {
    const token = this.env[r.tokenEnv];
    if (!token) throw new Error(`The environment variable ${r.tokenEnv} is not set.`);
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
      if (stdin !== undefined) child.stdin!.end(stdin);
      let out = '';
      let err = '';
      child.stdout!.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.stderr!.on('data', (c: Buffer) => (err += c.toString('utf8')));
      child.on('error', (e) => reject(new GitError(`Cannot start git: ${e.message}`, args, null)));
      child.on('close', (code) => {
        if (code === 0) resolve(out.trim());
        else reject(new GitError(`git ${args[0]} failed (exit code ${code}): ${err.trim()}`, args, code));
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

  /** Gets the current default branch from GitHub. Returns its name and its commit. */
  fetch(r: MirrorRepo): Promise<{ defaultBranch: string; baseSha: string }> {
    return this.serial(r.repo, async () => {
      const dir = await this.ensure(r);
      const env = this.authEnv(r);
      const head = await this.git(dir, ['ls-remote', '--symref', 'origin', 'HEAD'], env);
      const defaultBranch = /ref: refs\/heads\/(\S+)\s+HEAD/.exec(head)?.[1];
      if (!defaultBranch) throw new Error(`Cannot find the default branch of ${r.repo}.`);
      await this.git(
        dir,
        [
          'fetch',
          '--quiet',
          '--no-tags',
          'origin',
          `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
        ],
        env,
      );
      const baseSha = await this.git(dir, ['rev-parse', `refs/remotes/origin/${defaultBranch}`]);
      return { defaultBranch, baseSha };
    });
  }

  /** The commit of a local branch, or null. */
  tip(repo: string, branch: string): Promise<string | null> {
    return this.serial(repo, async () => {
      return this.revIfExists(this.path(repo), `refs/heads/${branch}`);
    });
  }

  /** The commit of a ref, or null if the ref does not exist. Only exit code 1 of "rev-parse --quiet" means "missing". */
  private async revIfExists(dir: string, ref: string): Promise<string | null> {
    try {
      return await this.git(dir, ['rev-parse', '--verify', '--quiet', ref]);
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null;
      throw err;
    }
  }

  /** Makes a bundle with the full history of the refs. */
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

  /** Takes a branch from a bundle that the agent made. Returns the new commit of the branch. */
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

  /** The commits of the branch after the base, oldest first. */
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
          return { sha: sha!, subject: rest.join('\t') };
        });
    });
  }

  /**
   * Commits one file to a branch of the mirror with Git plumbing commands. The mirror has no work tree.
   * If the branch does not exist, it starts from the base ref. Returns the new commit.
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

  /** The files that the branch changed after its merge base with the base ref. */
  changedFiles(repo: string, baseRef: string, branch: string): Promise<string[]> {
    return this.serial(repo, async () => {
      const out = await this.git(this.path(repo), ['diff', '--name-only', `${baseRef}...refs/heads/${branch}`]);
      return out.split('\n').filter(Boolean);
    });
  }

  /**
   * Pushes the task branch to GitHub.
   * The push uses `--force` because the factory owns the task branch. A person must not push to it:
   * the mirror is the source of the branch, and the next push removes the commits of a person.
   * See "Repository transfer" in `docs/DECISIONS.md`.
   */
  push(r: MirrorRepo, branch: string): Promise<void> {
    return this.serial(r.repo, async () => {
      await this.git(
        this.path(r.repo),
        ['push', '--quiet', '--force', 'origin', `refs/heads/${branch}:refs/heads/${branch}`],
        this.authEnv(r),
      );
    });
  }
}
