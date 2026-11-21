import { isDeepStrictEqual } from 'node:util';
import type { ConfigHolder } from '../config-holder';
import { onRepositoriesReplaced } from '../config-holder';
import type { Store } from '../db/store';
import type { Redactor } from '../events/log';
import type { GitHubTokens } from '../github/auth';
import type { RepoChecker } from '../repo-checker';
import { RUNNER_TOUCH_MS } from '../runner/liveness';
import type { RunnerPool } from '../runner/pool';
import type { Runner } from '../runner/types';
import { errorMessage, log } from '../util';
import { labelsOf } from './runners';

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
    void store.notifyLabelsChanged().catch((err) => log('main', `Cannot send the label change: ${errorMessage(err)}`));
  });
  const removeRedactorListener = holder.onReplace((next) =>
    redactor.add(next.secretEnvNames.map((n) => process.env[n]).filter((v): v is string => typeof v === 'string')),
  );
  const runnerTimer = setInterval(
    () => void store.touchRunners(runners.map((r) => r.name)).catch(() => undefined),
    RUNNER_TOUCH_MS,
  );
  return () => {
    removeRepoListener();
    removeLabelsListener();
    removeRedactorListener();
    clearInterval(runnerTimer);
  };
}
