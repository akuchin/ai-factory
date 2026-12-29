import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inputBundle } from '../src/agent/inputs';
import type { AgentInput, RepositoryInput } from '../src/agent/types';
import { LocalGitMirror } from '../src/git/mirror';
import { packTar, unpackTar } from '../src/files/tar';
import { describeCheckout } from '../src/temporal/agent-input';

vi.mock('../src/files/tar', async (original) => {
  const real = await original<typeof import('../src/files/tar')>();
  return { ...real, packTar: vi.fn(real.packTar) };
});

const at = (repo: string) => ({ repo, auth: { kind: 'token' as const, tokenEnv: 'X' } });
const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const REPO = 'o/r';

const run = (cwd: string, cmd: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', ...env },
  });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (cwd: string, ...args: string[]) => run(cwd, 'git', args);

class World {
  readonly data = mkdtempSync(join(tmpdir(), 'shallow-'));
  readonly mirror = new LocalGitMirror(this.data, { ...process.env });
  readonly work = join(this.data, 'work');
  readonly bare = this.mirror.path(REPO);

  constructor() {
    mkdirSync(this.bare, { recursive: true });
    git(this.bare, 'init', '--bare', '-q');
    mkdirSync(this.work);
    git(this.work, 'init', '-q', '-b', 'main');
    git(this.work, 'config', 'user.name', 'a');
    git(this.work, 'config', 'user.email', 'a@example.com');
  }

  commit(name: string): string {
    writeFileSync(join(this.work, name), name);
    git(this.work, 'add', name);
    git(this.work, 'commit', '-q', '-m', name);
    return git(this.work, 'rev-parse', 'HEAD');
  }

  commits(n: number, prefix: string): string[] {
    return Array.from({ length: n }, (_, i) => this.commit(`${prefix}${i}`));
  }

  push(local: string, ref: string): void {
    git(this.work, 'push', '-q', '-f', this.bare, `${local}:${ref}`);
  }

  unpack(tar: Uint8Array): string {
    const dir = mkdtempSync(join(this.data, 'unpacked-'));
    for (const [path, content] of Object.entries(unpackTar(tar))) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    mkdirSync(join(dir, 'refs'), { recursive: true });
    mkdirSync(join(dir, 'objects'), { recursive: true });
    return dir;
  }

  leftovers(): string[] {
    return readdirSync(this.bare).filter((n) => n.startsWith('tmp-'));
  }
}

const MAIN = 'refs/remotes/origin/main';
const BRANCH = 'refs/heads/factory/1';

describe('shallowRepository', () => {
  let w: World;
  beforeEach(() => {
    w = new World();
  });

  it('roots at the fork point of the task branch and keeps no older commit', async () => {
    const early = w.commits(5, 'a');
    const fork = w.commit('fork');
    w.commits(3, 'b');
    w.push('main', MAIN);
    git(w.work, 'checkout', '-q', '-b', 'factory/1', fork);
    w.commits(2, 'c');
    w.push('factory/1', BRANCH);
    const r = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH]);
    if (r.kind !== 'shallow') throw new Error(`not shallow: ${r.reason}`);
    expect(r.root).toBe(fork);
    const dir = w.unpack(r.tar);
    expect(git(dir, 'merge-base', MAIN, BRANCH)).toBe(fork);
    expect(git(dir, 'rev-list', '--count', '--all')).toBe(String(r.commits));
    expect(r.commits).toBe(6);
    expect(spawnSync('git', ['cat-file', '-e', early[0] ?? ''], { cwd: dir }).status).not.toBe(0);
    expect(w.leftovers()).toEqual([]);
  });

  it('has the root in the history of each ref when the base has a merge after the fork', async () => {
    w.commits(3, 'a');
    const fork = w.commit('fork');
    git(w.work, 'checkout', '-q', '-b', 'side');
    w.commits(2, 's');
    git(w.work, 'checkout', '-q', 'main');
    w.commits(2, 'm');
    git(w.work, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    w.commits(2, 'n');
    w.push('main', MAIN);
    git(w.work, 'checkout', '-q', '-b', 'factory/1', fork);
    w.commit('t');
    w.push('factory/1', BRANCH);
    const r = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH]);
    if (r.kind !== 'shallow') throw new Error(`not shallow: ${r.reason}`);
    const dir = w.unpack(r.tar);
    for (const ref of [MAIN, BRANCH]) expect(git(dir, 'merge-base', '--is-ancestor', r.root, ref)).toBe('');
    expect(r.root).toBe(fork);
  });

  it('takes the default branch of a story into the root', async () => {
    w.commits(4, 'a');
    const fork = w.commit('fork');
    w.commits(2, 'e');
    w.push('main', 'refs/remotes/origin/main');
    git(w.work, 'checkout', '-q', '-b', 'epic');
    w.commits(2, 'p');
    w.push('epic', 'refs/remotes/origin/epic');
    git(w.work, 'checkout', '-q', '-b', 'factory/1');
    w.commit('t');
    w.push('factory/1', BRANCH);
    git(w.work, 'checkout', '-q', 'main');
    w.commits(3, 'z');
    w.push('main', 'refs/remotes/origin/main');
    const refs = ['refs/remotes/origin/epic', 'refs/remotes/origin/main', BRANCH];
    const r = await w.mirror.shallowRepository(at(REPO), refs);
    if (r.kind !== 'shallow') throw new Error(`not shallow: ${r.reason}`);
    expect(r.root).toBe(git(w.bare, 'merge-base', '--octopus', ...refs));
    const dir = w.unpack(r.tar);
    for (const ref of refs) expect(git(dir, 'rev-parse', ref)).toBe(git(w.bare, 'rev-parse', ref));
    expect(fork).not.toBe(r.root);
  });

  it('starts no background maintenance, which changes the repository during the next fetch or the tar', async () => {
    w.commits(5, 'a');
    w.push('main', MAIN);
    w.commit('t');
    w.push('main', BRANCH);
    const trace = join(w.data, 'trace');
    const mirror = new LocalGitMirror(w.data, { ...process.env, GIT_TRACE: trace });
    const r = await mirror.shallowRepository(at(REPO), [MAIN, BRANCH]);
    expect(r.kind).toBe('shallow');
    const commands = readFileSync(trace, 'utf8');
    expect(commands).toContain('--depth');
    expect(commands).not.toContain('git maintenance run');
  });

  it('goes down to an older spec base and ignores a spec base that is not in the mirror', async () => {
    const early = w.commits(4, 'a');
    w.commits(4, 'b');
    const fork = w.commit('fork');
    w.commits(2, 'c');
    w.push('main', MAIN);
    const only = await w.mirror.shallowRepository(at(REPO), [MAIN], ['f'.repeat(40)]);
    if (only.kind !== 'shallow') throw new Error(`not shallow: ${only.reason}`);
    expect(only.root).toBe(git(w.bare, 'rev-parse', MAIN));
    git(w.work, 'checkout', '-q', '-b', 'factory/1', fork);
    w.commit('t');
    w.push('factory/1', BRANCH);
    const older = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH], [early[2] ?? '']);
    if (older.kind !== 'shallow') throw new Error(`not shallow: ${older.reason}`);
    expect(older.root).toBe(early[2]);
    const ignored = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH], ['f'.repeat(40)]);
    if (ignored.kind !== 'shallow') throw new Error(`not shallow: ${ignored.reason}`);
    expect(ignored.root).toBe(fork);
  });

  it('gives the full bundle when the refs have no common commit', async () => {
    w.commits(3, 'a');
    w.push('main', MAIN);
    git(w.work, 'checkout', '-q', '--orphan', 'other');
    w.commit('o');
    w.push('other', BRANCH);
    const r = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH]);
    expect(r).toMatchObject({ kind: 'full', reason: 'no common commit of the refs' });
    expect(w.leftovers()).toEqual([]);
  });

  it('gives the full bundle when the short history is not smaller', async () => {
    const first = w.commit('first');
    w.push('main', MAIN);
    git(w.work, 'checkout', '-q', '-b', 'factory/1', first);
    w.commits(3, 'b');
    w.push('factory/1', BRANCH);
    const r = await w.mirror.shallowRepository(at(REPO), [MAIN, BRANCH]);
    expect(r).toMatchObject({ kind: 'full', reason: 'the short history is not smaller' });
  });

  it('removes the temporary folder after an error', async () => {
    w.commits(5, 'a');
    w.push('main', MAIN);
    const { packTar: mocked } = await import('../src/files/tar');
    vi.mocked(mocked).mockImplementationOnce(() => {
      throw new Error('pack failed');
    });
    await expect(w.mirror.shallowRepository(at(REPO), [MAIN])).rejects.toThrow('pack failed');
    expect(w.leftovers()).toEqual([]);
  });
});

describe('setup.sh and finish.sh with a shallow input', () => {
  const place = (root: string, name: string, dest: string) =>
    writeFileSync(dest, readFileSync(`${scripts}${name}`, 'utf8').replaceAll('/work/', `${root}/work/`));

  const prepare = async (withBranch: boolean) => {
    const w = new World();
    w.commits(6, 'a');
    const fork = w.commit('fork');
    w.commits(3, 'b');
    w.push('main', MAIN);
    if (withBranch) {
      git(w.work, 'checkout', '-q', '-b', 'factory/1', fork);
      w.commit('task');
      w.push('factory/1', BRANCH);
    }
    git(w.work, 'checkout', '-q', 'main');
    const refs = withBranch ? [MAIN, BRANCH] : [MAIN];
    const r = await w.mirror.shallowRepository(at(REPO), refs);
    if (r.kind !== 'shallow') throw new Error(`not shallow: ${r.reason}`);
    const root = mkdtempSync(join(tmpdir(), 'shallow-run-'));
    mkdirSync(join(root, 'work/in/with'), { recursive: true });
    mkdirSync(join(root, 'work/out'));
    for (const name of ['setup.sh', 'finish.sh', 'lib.sh']) place(root, name, join(root, 'work/in', name));
    writeFileSync(join(root, 'work/in/repo.git.tar'), r.tar);
    writeFileSync(join(root, 'work/in/with/tools.git.tar'), r.tar);
    const tip = withBranch ? git(w.bare, 'rev-parse', BRANCH) : '';
    writeFileSync(
      join(root, 'work/in/with.tsv'),
      `tools\to/tools\tmain\t${tip || '-'}\t${tip || git(w.bare, 'rev-parse', MAIN)}\n`,
    );
    const env = {
      FACTORY_GIT_NAME: 'a',
      FACTORY_GIT_EMAIL: 'a@example.com',
      FACTORY_BRANCH: 'factory/1',
      FACTORY_BASE: 'main',
      FACTORY_BRANCH_TIP: tip,
      FACTORY_REPO_URL: 'https://github.com/o/r.git',
      FACTORY_START: tip || git(w.bare, 'rev-parse', MAIN),
      TMPDIR: join(root, 'tmp'),
    };
    mkdirSync(env.TMPDIR);
    run(root, 'sh', [join(root, 'work/in/setup.sh')], env);
    return { w, root, env, fork };
  };

  it('checks out the main repository and a with repository, and removes the tar and the temporary folders', async () => {
    const { root } = await prepare(true);
    for (const folder of ['work/repo', 'work/repo/tools']) {
      expect(git(join(root, folder), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('factory/1');
    }
    expect(existsSync(join(root, 'work/in/repo.git.tar'))).toBe(false);
    expect(existsSync(join(root, 'work/in/with/tools.git.tar'))).toBe(false);
    expect(readdirSync(join(root, 'tmp'))).toEqual([]);
  });

  it('merges the base and shows only the task change in the diff', async () => {
    const { root } = await prepare(true);
    const repo = join(root, 'work/repo');
    git(repo, 'merge', '-q', '--no-edit', 'origin/main');
    expect(git(repo, 'diff', '--name-only', 'origin/main...HEAD')).toBe('task');
  });

  it('gives a bundle that importBranch takes into the full mirror', async () => {
    const { w, root, env } = await prepare(true);
    const repo = join(root, 'work/repo');
    writeFileSync(join(repo, 'new'), 'new');
    git(repo, 'add', 'new');
    git(repo, 'commit', '-q', '-m', 'new');
    run(root, 'sh', [join(root, 'work/in/finish.sh')], env);
    const bundle = new Uint8Array(readFileSync(join(root, 'work/out/branch.bundle')));
    const head = await w.mirror.importBranch(at(REPO), bundle, 'factory/1');
    expect(head).toBe(git(repo, 'rev-parse', 'HEAD'));
  });

  it('lets the agent make the branch and commit when there is no task branch', async () => {
    const { w, root, env } = await prepare(false);
    const repo = join(root, 'work/repo');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('factory/1');
    writeFileSync(join(repo, 'new'), 'new');
    git(repo, 'add', 'new');
    git(repo, 'commit', '-q', '-m', 'new');
    run(root, 'sh', [join(root, 'work/in/finish.sh')], env);
    const bundle = new Uint8Array(readFileSync(join(root, 'work/out/branch.bundle')));
    expect(await w.mirror.importBranch(at(REPO), bundle, 'factory/1')).toBe(git(repo, 'rev-parse', 'HEAD'));
  });

  it('still takes a bundle input as before', async () => {
    const w = new World();
    w.commits(3, 'a');
    w.push('main', MAIN);
    const bundle = await w.mirror.bundle(at(REPO), [MAIN]);
    const root = mkdtempSync(join(tmpdir(), 'bundle-run-'));
    mkdirSync(join(root, 'work/in'), { recursive: true });
    mkdirSync(join(root, 'work/out'));
    for (const name of ['setup.sh', 'lib.sh']) place(root, name, join(root, 'work/in', name));
    writeFileSync(join(root, 'work/in/repo.bundle'), bundle);
    run(root, 'sh', [join(root, 'work/in/setup.sh')], {
      FACTORY_GIT_NAME: 'a',
      FACTORY_GIT_EMAIL: 'a@example.com',
      FACTORY_BRANCH: 'factory/1',
      FACTORY_BASE: 'main',
      FACTORY_BRANCH_TIP: '',
      FACTORY_REPO_URL: 'https://github.com/o/r.git',
    });
    expect(git(join(root, 'work/repo'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('factory/1');
    expect(existsSync(join(root, 'work/in/repo.bundle'))).toBe(false);
  });
});

describe('the run input', () => {
  const input = {
    issue: { title: 't', url: 'u', body: 'b', comments: [] },
    findings: [],
    prepare: null,
  } as unknown as AgentInput;
  const tar = packTar({ HEAD: new Uint8Array() });
  const shallow = { root: 'a'.repeat(40), commits: 3 };
  const repo = (isShallow: boolean): RepositoryInput =>
    ({
      bundle: isShallow ? tar : new Uint8Array(),
      ...(isShallow ? { shallow } : {}),
      with: [
        {
          path: 'api',
          repo: 'o/api',
          defaultBranch: 'main',
          baseSha: 'b',
          branchTip: null,
          bundle: isShallow ? tar : new Uint8Array(),
          ...(isShallow ? { shallow } : {}),
        },
      ],
    }) as unknown as RepositoryInput;

  it('names the files by the kind of the checkout', () => {
    const names = (s: boolean) => Object.keys(inputBundle(input, repo(s))).filter((n) => /bundle|\.tar/.test(n));
    expect(names(false)).toEqual(['in/repo.bundle', 'in/with/api.bundle']);
    expect(names(true)).toEqual(['in/repo.git.tar', 'in/with/api.git.tar']);
  });

  it('describes both kinds of checkout', () => {
    const f = { defaultBranch: 'main', baseSha: 'b'.repeat(40), tip: null };
    expect(describeCheckout({ ...f, bundle: new Uint8Array(1048576) }, 'factory/1')).toBe(
      'main at bbbbbbb, branch factory/1 (new). Bundle: 1.0 MB.',
    );
    expect(
      describeCheckout(
        { ...f, bundle: new Uint8Array(2097152), shallow: { root: 'd'.repeat(40), commits: 37 } },
        'factory/1',
      ),
    ).toBe('main at bbbbbbb, branch factory/1 (new). Shallow from ddddddd (37 commits). Size: 2.0 MB.');
  });
});
