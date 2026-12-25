import { findRepo } from '../config/select';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { authEnvNames } from '../github/auth';
import { runnerMatches } from '../runner/labels';
import { RUNNER_OFFLINE_SECONDS } from '../runner/liveness';

export interface RepositoryQueriesDeps {
  store: {
    runners: Pick<Store['runners'], 'listRunners'>;
    repositories: Pick<Store['repositories'], 'listRepositories'>;
  };
  holder: ConfigHolder;
  env: NodeJS.ProcessEnv;
}

export function createRepositoryQueries({ store, holder, env }: RepositoryQueriesDeps) {
  return {
    async listRunners() {
      const configured = holder.current().runners;
      return (await store.runners.listRunners(RUNNER_OFFLINE_SECONDS)).map((r) => ({
        ...r,
        labels: configured.find((c) => c.name === r.name)?.labels ?? [],
      }));
    },

    async listRepositories(canView: (repo: string) => boolean) {
      return (await store.repositories.listRepositories())
        .filter((r) => canView(r.repo))
        .map((r) => {
          const config = holder.current();
          const auth = findRepo(config, r.repo)?.auth;
          const runsOn = findRepo(config, r.repo)?.runsOn ?? [];
          const runners = config.runners.filter((c) => runnerMatches(c, runsOn)).map((c) => c.name);
          return {
            ...r,
            runsOn,
            runners,
            authPresent: Boolean(auth && authEnvNames(auth).every((name) => env[name])),
          };
        });
    },
  };
}

export type RepositoryQueries = ReturnType<typeof createRepositoryQueries>;
