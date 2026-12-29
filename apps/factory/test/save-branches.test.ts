import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from '../src/db/migrations';
import { Store } from '../src/db/store';
import { githubIssueRef } from '../src/domain/task';
import { saveBranches } from '../src/startup/save-branches';
import { FileObjectStore } from '../src/storage/file-store';
import { branchBundleKey } from '../src/storage/keys';
import type { ObjectStore } from '../src/storage/object-store';
import { BASE, durableSetup, git, REPO_REF } from './helpers/durable';
import { memoryObjects } from './helpers/memory-objects';

let db: PGlite;
let server: PGLiteSocketServer;
let store: Store;
let issue = 0;

beforeAll(async () => {
  db = await PGlite.create();
  server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 20 });
  await server.start();
  store = Store.connect(`postgres://postgres:postgres@${server.getServerConn()}/postgres`);
  await migrate(store.pool);
}, 60_000);

afterAll(async () => {
  await store.close();
  await server.stop();
  await db.close();
});

beforeEach(() => store.pool.query('delete from saved_branches; delete from task_repos; delete from tasks'));
afterEach(() => vi.restoreAllMocks());

async function task(state: string, o: { branch?: string; epic?: number; repos?: string[] } = {}) {
  const number = ++issue;
  const { id } = await store.tasks.ensureTask(
    REPO_REF.repo,
    githubIssueRef(number, 'Task', `https://github.com/o/r/issues/${number}`),
    `wf-${number}`,
    'task',
    'factory',
  );
  await store.pool.query('update tasks set state = $2 where id = $1', [id, state]);
  if (o.epic) {
    await store.pool.query(`update tasks set kind = 'story', epic_id = $2, story_key = 's' where id = $1`, [
      id,
      o.epic,
    ]);
  }
  if (o.branch) await store.prs.setTaskBranch(id, o.branch, `head-of-${o.branch}`);
  for (const repo of o.repos ?? []) await store.prs.setTaskRepoBranch(id, repo, o.branch!, 'head-with');
  return id;
}

async function branchesBeforeTheUpgrade(s: ReturnType<typeof durableSetup>, repo: string, names: string[]) {
  const old = s.open({
    records: { ...store.savedBranches, get: async () => null, set: async () => {}, headSha: async () => null },
  });
  const ref = { ...REPO_REF, repo };
  await old.fetch(ref);
  for (const branch of names) {
    await old.createBranch(ref, branch, BASE);
    const dir = old.path(repo);
    const tree = git(dir, 'rev-parse', `${branch}^{tree}`);
    git(dir, 'update-ref', `refs/heads/${branch}`, git(dir, 'commit-tree', tree, '-p', branch, '-m', branch));
  }
  s.stored.clear();
}

const start = (s: ReturnType<typeof durableSetup>, objects: ObjectStore = s.objects) =>
  saveBranches({
    dataDir: s.data,
    mirror: s.open({ records: store.savedBranches, objects }),
    branches: store.savedBranches,
    objects,
    waitsMs: [],
  });

const rows = async () =>
  (await store.pool.query('select repo, branch, sha, bundle_sha256, updated_at from saved_branches order by 1, 2'))
    .rows;
const savedNames = async () => (await rows()).map((r) => `${r.repo} ${r.branch}`);

describe('the first start after an upgrade', () => {
  it('saves the branches of the tasks that can continue, and a second start changes nothing', async () => {
    const s = durableSetup();
    await task('coding', { branch: 'f/coding', repos: ['o/with'] });
    await task('failed', { branch: 'f/failed' });
    await task('stopped', { branch: 'f/stopped' });
    await task('pr_ready', { branch: 'f/pr-ready' });
    await task('cancelled', { branch: 'f/cancelled' });
    await task('merged', { branch: 'f/merged' });
    const epic = await task('coding', { branch: 'f/epic' });
    await task('cancelled', { branch: 'f/story', epic });
    const names = ['coding', 'failed', 'stopped', 'pr-ready', 'cancelled', 'merged', 'epic', 'story'];
    await branchesBeforeTheUpgrade(
      s,
      'o/r',
      names.map((n) => `f/${n}`),
    );
    await branchesBeforeTheUpgrade(s, 'o/with', ['f/coding']);

    await start(s);
    expect(await savedNames()).toEqual(
      ['coding', 'epic', 'failed', 'pr-ready', 'stopped', 'story']
        .map((n) => `o/r f/${n}`)
        .sort()
        .concat('o/with f/coding')
        .sort(),
    );
    const first = { rows: await rows(), objects: [...s.stored.keys()].sort() };
    expect(first.objects).toHaveLength(7);

    await start(s);
    expect({ rows: await rows(), objects: [...s.stored.keys()].sort() }).toEqual(first);
  });

  it('names a branch that is not in the mirror, continues, and says nothing for a task with no branch', async () => {
    const s = durableSetup();
    const lost = await task('coding', { branch: 'f/lost' });
    const simulated = await task('coding');
    const lines = vi.spyOn(console, 'log').mockImplementation(() => {});
    await start(s);
    const out = lines.mock.calls.flat().join('\n');
    expect(out).toContain(`Task ${lost}: cannot save the branch f/lost of o/r at head-of-f/lost`);
    expect(out).not.toContain(`Task ${simulated}:`);
    const mirror = s.open({ records: store.savedBranches });
    await expect(mirror.tip(REPO_REF, 'f/lost')).rejects.toThrow('f/lost of o/r at head-of-f/lost');
  });

  it('stops when the object store fails', async () => {
    const s = durableSetup();
    await task('coding', { branch: 'f/one' });
    await branchesBeforeTheUpgrade(s, 'o/r', ['f/one']);
    const down: ObjectStore = { ...s.objects, put: async () => Promise.reject(new Error('the store is down')) };
    await expect(start(s, down)).rejects.toThrow('the store is down');
    expect(await rows()).toEqual([]);
  });
});

describe('a change from the file store to a cloud store', () => {
  async function savedInFiles() {
    const s = durableSetup();
    const files = new FileObjectStore(s.data);
    mkdirSync(s.data, { recursive: true });
    await task('coding', { branch: 'f/one' });
    await branchesBeforeTheUpgrade(s, 'o/r', ['f/one']);
    await start(s, files);
    const [row] = await rows();
    const key = branchBundleKey('o/r', 'f/one', row.sha);
    return { s, files, key, path: join(s.data, key) };
  }

  it('moves the bundles', async () => {
    const { s, path, key } = await savedInFiles();
    const cloud = memoryObjects();
    await start(s, cloud.store);
    expect([...cloud.objects.keys()]).toEqual([key]);
    expect(existsSync(path)).toBe(false);
  });

  it('does not upload a file with a wrong checksum, and keeps it', async () => {
    const { s, files, path, key } = await savedInFiles();
    await files.put(key, Buffer.from('damaged'));
    const cloud = memoryObjects();
    await start(s, cloud.store);
    expect(cloud.objects.size).toBe(0);
    expect(existsSync(path)).toBe(true);
  });
});
