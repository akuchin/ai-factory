import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SavedBranchRepository } from '../db/saved-branches';
import { removeIfEmpty } from '../events/run-log-store';
import { GitError, type LocalGitMirror } from '../git/mirror';
import { branchBundleKey } from '../storage/keys';
import type { ObjectStore } from '../storage/object-store';
import { errorMessage, log, withRetries } from '../util';

interface Options {
  dataDir: string;
  mirror: LocalGitMirror;
  branches: SavedBranchRepository;
  objects: ObjectStore;
  waitsMs?: number[];
}

async function uploadBundles({ dataDir, branches, objects, waitsMs }: Options): Promise<void> {
  if (objects.type === 'file') return;
  for (const r of await branches.bundles()) {
    const key = branchBundleKey(r.repo, r.branch, r.sha);
    const path = join(dataDir, key);
    const bundle = await readFile(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!bundle) continue;
    if (createHash('sha256').update(bundle).digest('hex') !== r.bundleSha256) {
      log('main', `${path} does not have the checksum of the record. It is not uploaded.`);
      continue;
    }
    await withRetries(() => objects.put(key, bundle, 'application/octet-stream'), waitsMs);
    rmSync(path, { force: true });
    removeIfEmpty(dirname(path));
  }
}

export async function saveBranches(o: Options): Promise<void> {
  await uploadBundles(o);
  for (const b of await o.branches.unsavedOfOpenTasks()) {
    let reason = 'it is not in the Git mirror';
    const saved = await o.mirror.saveLocal(b.repo, b.branch).catch((err) => {
      if (!(err instanceof GitError)) throw err;
      reason = errorMessage(err);
      return false;
    });
    if (!saved && b.headSha) {
      log('main', `Task ${b.taskId}: cannot save the branch ${b.branch} of ${b.repo} at ${b.headSha}: ${reason}.`);
    }
  }
}
