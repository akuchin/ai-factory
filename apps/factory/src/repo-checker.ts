import { agentFor, type Config } from './config';
import type { Store } from './db/store';
import type { GitHubClient } from './github/github';
import { buildPipeline, PipelineError } from './pipeline/load';
import { grantedSecrets } from './secrets';
import { errorMessage, log } from './util';

export interface RepoCheckerDeps {
  config: Config;
  store: Pick<Store, 'setRepoChecks'>;
  github: Pick<GitHubClient, 'check'>;
  agentNames: string[];
}

/**
 * Checks the repositories on a timer and on request.
 * A call during a running check gets the promise of that check.
 */
export class RepoChecker {
  private current: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: RepoCheckerDeps) {}

  start(): void {
    void this.checkAll();
    this.timer = setInterval(() => void this.checkAll(), this.deps.config.checkIntervalSeconds * 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Not async: the caller gets the same promise object as the running call.
  checkAll(): Promise<void> {
    if (this.current) return this.current;
    const p: Promise<void> = this.run().finally(() => {
      if (this.current === p) this.current = null;
    });
    this.current = p;
    return p;
  }

  private async run(): Promise<void> {
    const { config, store, github, agentNames } = this.deps;
    for (const r of config.repositories) {
      try {
        await store.setRepoChecks(
          r.repo,
          await github.check(
            r,
            async (text, read) => {
              try {
                await buildPipeline(text, {
                  defaultAgent: agentFor(config, r),
                  agents: agentNames,
                  readFile: read,
                  source: 'check',
                  grantedSecrets: grantedSecrets(config, r),
                });
                return null;
              } catch (err) {
                if (err instanceof PipelineError) return err.message;
                throw err;
              }
            },
            r.with,
          ),
        );
      } catch (err) {
        log('checks', `${r.repo}: ${errorMessage(err)}`);
      }
    }
  }
}
