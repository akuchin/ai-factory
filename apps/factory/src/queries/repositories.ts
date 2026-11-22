import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { authEnvNames } from '../github/auth';
import { runnerMatches } from '../runner/labels';
import { RUNNER_OFFLINE_SECONDS } from '../runner/liveness';

export interface RepositoryQueriesDeps {
  store: Pick<Store, 'listRunners' | 'listRepositories'>;
  holder: ConfigHolder;
  env: NodeJS.ProcessEnv;
}

export function createRepositoryQueries({ store, holder, env }: RepositoryQueriesDeps) {
  return {
    async listRunners() {
      const configured = holder.current().runners;
      return (await store.listRunners(RUNNER_OFFLINE_SECONDS)).map((r) => ({
        ...r,
        labels: configured.find((c) => c.name === r.name)?.labels ?? [],
      }));
    },

    async listRepositories(canView: (repo: string) => boolean) {
      return (await store.listRepositories())
        .filter((r) => canView(r.repo))
        .map((r) => {
          const config = holder.current();
          const auth = config.repositories.find((c) => c.repo === r.repo)?.auth;
          const runsOn = config.repositories.find((c) => c.repo === r.repo)?.runsOn ?? [];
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
