import type { OnboardingReport } from '@ai-factory/shared';
import type { RepositoryBootstrap } from '../bootstrap/bootstrap';
import type { Config, RepoConfig } from '../config';
import type { Store } from '../db/store';
import { startedOnboarding } from '../domain/onboarding';
import type { CodeHost } from '../code-host/code-host';
import { PIPELINE_PATH } from '../pipeline/load';
import { errorMessage } from '../util';
import { CHECK_RUNS, environmentCheckRuns, ONBOARDING, onboardingRuns } from './repository-runs';
import { type CommandResult, conflict } from './task-commands';
import type { WorkflowStart, WorkflowStarter } from './workflow-starter';

export const WRITE_OFF = 'GitHub writes are off (github.write: false). The factory cannot open the bootstrap PR.';
export const EXISTS = '.ai-factory/pipeline.yaml already exists on the default branch.';
const OPEN_PR = 'A bootstrap PR is open. Merge it or close it first.';

export interface OnboardingCommandsDeps {
  store: {
    onboarding: Pick<Store['onboarding'], 'getOnboarding' | 'startOnboarding' | 'saveOnboarding'>;
    environmentChecks: Pick<Store['environmentChecks'], 'getEnvironmentCheck'>;
  };
  workflows: Pick<WorkflowStarter, 'startOnboarding'>;
  codeHost?: Pick<CodeHost, 'write' | 'defaultBranchReader'>;
  bootstrap: Pick<RepositoryBootstrap, 'serial' | 'openPullRequestOf'>;
}

type Started = CommandResult<{ report: OnboardingReport }>;

export function createOnboardingCommands({ store, workflows, codeHost, bootstrap }: OnboardingCommandsDeps) {
  const isRunning = (repo: string) => onboardingRuns(store.onboarding, repo);

  const startNow = async (repo: RepoConfig, config: Config): Promise<Started> => {
    if (!codeHost?.write) return conflict(WRITE_OFF);
    if (await isRunning(repo.repo)) return conflict(ONBOARDING);
    if (await environmentCheckRuns(store.environmentChecks, repo.repo)) return conflict(CHECK_RUNS);
    const base = await codeHost.defaultBranchReader(repo);
    if ((await base.read(PIPELINE_PATH)) !== null) return conflict(EXISTS);
    if (await bootstrap.openPullRequestOf(repo)) return conflict(OPEN_PR);
    const { model, maxRounds, maxMinutes, maxCostUsd } = config.onboarding;
    const report = startedOnboarding(repo.repo, maxRounds);
    if (!(await store.onboarding.startOnboarding(repo.repo, report))) return conflict(ONBOARDING);
    const saveFailure = (error: string) =>
      store.onboarding.saveOnboarding(repo.repo, {
        ...report,
        state: 'error',
        error,
        finishedAt: new Date().toISOString(),
      });
    let start: WorkflowStart;
    try {
      start = await workflows.startOnboarding(`onboarding/${repo.repo}`, {
        repo: repo.repo,
        maxRounds,
        limits: { model, maxCostUsd, maxSeconds: Math.round(maxMinutes * 60) },
      });
    } catch (err) {
      await saveFailure(errorMessage(err));
      throw err;
    }
    if (!start.started) {
      await saveFailure(start.error);
      return conflict(ONBOARDING);
    }
    return { ok: true, report };
  };

  return {
    isRunning,
    start: (repo: RepoConfig, config: Config): Promise<Started> =>
      bootstrap.serial(repo.repo, () => startNow(repo, config)),
  };
}

export type OnboardingCommands = ReturnType<typeof createOnboardingCommands>;
