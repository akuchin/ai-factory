import type { EnvironmentCheckReport } from '@ai-factory/shared';
import type { RepositoryBootstrap } from '../bootstrap/bootstrap';
import type { RepoConfig } from '../config';
import type { Store } from '../db/store';
import { BOOTSTRAP_BRANCH } from '../domain/branches';
import { startedReport } from '../domain/environment-check';
import type { CodeHost } from '../code-host/code-host';
import { errorMessage } from '../util';
import { CHECK_RUNS, ONBOARDING, onboardingRuns } from './repository-runs';
import { type CommandResult, conflict } from './task-commands';
import type { WorkflowStart, WorkflowStarter } from './workflow-starter';

const NO_BOOTSTRAP = 'The bootstrap branch does not exist.';

export interface EnvironmentCheckCommandsDeps {
  store: {
    onboarding: Pick<Store['onboarding'], 'getOnboarding'>;
    environmentChecks: Pick<Store['environmentChecks'], 'startEnvironmentCheck' | 'finishEnvironmentCheck'>;
  };
  workflows: Pick<WorkflowStarter, 'startEnvironmentCheck'>;
  codeHost: Pick<CodeHost, 'branchExists'>;
  bootstrap: Pick<RepositoryBootstrap, 'serial'>;
}

export function createEnvironmentCheckCommands({
  store,
  workflows,
  codeHost,
  bootstrap,
}: EnvironmentCheckCommandsDeps) {
  return {
    async start(
      repo: RepoConfig,
      branch: EnvironmentCheckReport['branch'],
    ): Promise<CommandResult<{ report: EnvironmentCheckReport }>> {
      const name = repo.repo;
      if (branch === 'bootstrap' && !(await codeHost.branchExists(repo, BOOTSTRAP_BRANCH))) {
        return conflict(NO_BOOTSTRAP);
      }
      const report = startedReport(name, branch, new Date().toISOString());
      const refused = await bootstrap.serial(name, async () => {
        if (await onboardingRuns(store.onboarding, name)) return ONBOARDING;
        return (await store.environmentChecks.startEnvironmentCheck(name, report)) ? null : CHECK_RUNS;
      });
      if (refused) return conflict(refused);
      let start: WorkflowStart;
      try {
        start = await workflows.startEnvironmentCheck(`environment-check/${name}`, { repo: name, branch });
      } catch (err) {
        await store.environmentChecks.finishEnvironmentCheck(name, {
          ...report,
          state: 'error',
          error: errorMessage(err),
          finishedAt: new Date().toISOString(),
        });
        throw err;
      }
      return start.started ? { ok: true, report } : conflict(CHECK_RUNS);
    },
  };
}

export type EnvironmentCheckCommands = ReturnType<typeof createEnvironmentCheckCommands>;
