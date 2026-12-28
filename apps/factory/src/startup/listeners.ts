import { isDeepStrictEqual } from 'node:util';
import type { ConfigHolder } from '../config-holder';
import type { Config } from '../config';
import type { Store } from '../db/store';
import type { Redactor } from '../events/log';
import { describeAuth, type GitHubTokens } from '../github/auth';
import type { RepoChecker } from '../repo-checker';
import { RUNNER_TOUCH_MS } from '../runner/liveness';
import type { RunnerPool } from '../runner/pool';
import type { Runner } from '../runner/types';
import { errorMessage, log } from '../util';
import { labelsOf } from './runners';

const DISK_CHECK_MS = 60_000;

export const repositoryRows = (config: Config) =>
  config.repositories.map((r) => ({ ...r, auth: describeAuth(r.auth) }));

export async function onRepositoriesReplaced(
  deps: {
    store: { repositories: Pick<Store['repositories'], 'syncRepositories'> };
    checker: { checkRepos(repos: string[]): Promise<void> };
    tokens: Pick<GitHubTokens, 'missingEnv'>;
  },
  next: Config,
  prev: Config,
): Promise<void> {
  const before = new Map(prev.repositories.map((r) => [r.repo, r]));
  const after = new Map(next.repositories.map((r) => [r.repo, r]));
  const added = [...after.keys()].filter((n) => !before.has(n));
  const removed = [...before.keys()].filter((n) => !after.has(n));
  const changed = [...after.keys()].filter((n) => before.has(n) && !isDeepStrictEqual(before.get(n), after.get(n)));
  await deps.store.repositories.syncRepositories(repositoryRows(next));
  if (added.length) log('config', `Added repositories: ${added.join(', ')}`);
  if (removed.length) log('config', `Removed repositories: ${removed.join(', ')}`);
  for (const r of next.repositories.filter((x) => added.includes(x.repo))) {
    const missing = deps.tokens.missingEnv(r.auth);
    if (missing) log('config', `Warning: ${missing} is not set. ${r.repo} cannot be polled.`);
  }
  const toCheck = [...added, ...changed];
  if (toCheck.length) await deps.checker.checkRepos(toCheck);
}

export function startListeners(o: {
  holder: ConfigHolder;
  store: Store;
  checker: RepoChecker;
  tokens: GitHubTokens;
  pool: RunnerPool;
  redactor: Redactor;
  runners: Runner[];
}): () => void {
  const { holder, store, checker, tokens, pool, redactor, runners } = o;
  const removeRepoListener = holder.onReplace((next, prev) =>
    onRepositoriesReplaced({ store, checker, tokens }, next, prev),
  );
  const removeLabelsListener = holder.onReplace((next, prev) => {
    pool.setLabels(labelsOf(next));
    const runnersChanged = !isDeepStrictEqual(labelsOf(next), labelsOf(prev));
    const reposChanged = !isDeepStrictEqual(
      next.repositories.map((r) => [r.repo, r.runsOn]),
      prev.repositories.map((r) => [r.repo, r.runsOn]),
    );
    if (!runnersChanged && !reposChanged) return;
    void store.changes
      .labelsChanged()
      .catch((err) => log('main', `Cannot send the label change: ${errorMessage(err)}`));
  });
  const removeRedactorListener = holder.onReplace((next) =>
    redactor.add(next.secretEnvNames.map((n) => process.env[n]).filter((v): v is string => typeof v === 'string')),
  );
  const runnerTimer = setInterval(
    () => void store.runners.touchRunners(runners.map((r) => r.name)).catch(() => undefined),
    RUNNER_TOUCH_MS,
  );
  const diskTimer = setInterval(
    () => void pool.keepDisks().catch((err) => log('main', `Cannot clean the runners: ${errorMessage(err)}`)),
    DISK_CHECK_MS,
  );
  return () => {
    removeRepoListener();
    removeLabelsListener();
    removeRedactorListener();
    clearInterval(runnerTimer);
    clearInterval(diskTimer);
  };
}
