import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BranchRecord, BranchRecords } from '../../src/git/branch-records';
import { LocalGitMirror } from '../../src/git/mirror';
import type { ObjectStore } from '../../src/storage/object-store';
import { memoryObjects } from './memory-objects';

export const BRANCH = 'factory/1';
export const AUTHOR = { name: 'T', email: 't@example.com' };
export const REPO_REF = { repo: 'o/r', auth: { kind: 'token' as const, tokenEnv: 'BRANCH_TEST_TOKEN' } };
export const BASE = 'refs/remotes/origin/main';

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', `user.name=${AUTHOR.name}`, '-c', `user.email=${AUTHOR.email}`, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

export function memoryRecords(headSha: (repo: string, branch: string) => string | null = () => null) {
  const rows = new Map<string, BranchRecord>();
  const records: BranchRecords = {
    get: async (repo, branch) => rows.get(`${repo} ${branch}`) ?? null,
    set: async (repo, branch, record) => void rows.set(`${repo} ${branch}`, record),
    headSha: async (repo, branch) => headSha(repo, branch),
  };
  return { records, rows };
}

export function originRepository(dir: string) {
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  const commit = (file: string) => {
    writeFileSync(join(work, file), `${file}\n`);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', file);
    git(work, 'push', '-q', '--force', origin, 'main');
    return git(work, 'rev-parse', 'HEAD');
  };
  commit('README.md');
  return { origin, work, commit };
}

export function durableSetup(o: { objects?: ObjectStore; head?: () => string | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'durable-'));
  const remote = originRepository(dir);
  const data = join(dir, 'data');
  const memory = memoryObjects();
  const objects = o.objects ?? memory.store;
  const { records, rows } = memoryRecords(o.head);
  const env = { ...process.env, BRANCH_TEST_TOKEN: 'not-used' };
  const open = (over: { records?: BranchRecords; objects?: ObjectStore } = {}) =>
    new LocalGitMirror(data, env, () => remote.origin, undefined, {
      records: over.records ?? records,
      objects: over.objects ?? objects,
      waitsMs: [],
    });
  const mirror = open();
  const commit = async (path: string, m = mirror) => {
    await m.fetch(REPO_REF);
    return m.commitFile(REPO_REF, {
      branch: BRANCH,
      baseRef: BASE,
      path,
      content: `${path}\n`,
      message: path,
      author: AUTHOR,
    });
  };
  return {
    ...remote,
    data,
    mirror,
    open,
    commit,
    records,
    rows,
    objects,
    stored: memory.objects,
    record: () => rows.get(`o/r ${BRANCH}`)!,
    files: (ref = `refs/heads/${BRANCH}`) =>
      git(mirror.path('o/r'), 'ls-tree', '--name-only', ref).split('\n').filter(Boolean),
    loseDisk: () => rmSync(data, { recursive: true, force: true }),
  };
}

export async function branchSurvivesLossOfTheDisk(objects: ObjectStore) {
  const s = durableSetup({ objects });
  await s.commit('a.txt');
  const sha = await s.commit('b.txt');
  s.loseDisk();
  return { expected: sha, restored: await s.mirror.tip(REPO_REF, BRANCH), files: s.files() };
}
