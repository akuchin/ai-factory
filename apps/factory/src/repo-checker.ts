import { pipelineLayers } from './config';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import type { GitHubClient } from './github/github';
import { tryBuildPipeline } from './pipeline/load';
import { grantedSecrets } from './secrets';
import { errorMessage, log } from './util';

export interface RepoCheckerDeps {
  holder: ConfigHolder;
  store: Pick<Store, 'setRepoChecks'>;
  github: Pick<GitHubClient, 'check'>;
  agentNames: string[];
}

/** A call during a running check gets the promise of that check. */
export class RepoChecker {
  private current: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private intervalSeconds = 0;

  constructor(private readonly deps: RepoCheckerDeps) {}

  start(): void {
    this.stop();
    void this.checkAll();
    const tick = () => void this.checkAll();
    this.intervalSeconds = this.deps.holder.current().checkIntervalSeconds;
    this.timer = setInterval(tick, this.intervalSeconds * 1000);
    this.unsubscribe = this.deps.holder.onReplace((next) => {
      if (next.checkIntervalSeconds === this.intervalSeconds) return;
      if (this.timer) clearInterval(this.timer);
      this.intervalSeconds = next.checkIntervalSeconds;
      this.timer = setInterval(tick, this.intervalSeconds * 1000);
    });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async checkRepos(repos: string[]): Promise<void> {
    // A running check can use the old config, so it ends first.
    await this.current?.catch(() => undefined);
    return this.checkAll(repos);
  }

  // Not async: the caller gets the same promise object as the running call.
  checkAll(only?: string[]): Promise<void> {
    if (this.current) return this.current;
    const p: Promise<void> = this.run(only).finally(() => {
      if (this.current === p) this.current = null;
    });
    this.current = p;
    return p;
  }

  private async run(only?: string[]): Promise<void> {
    const { store, github, agentNames } = this.deps;
    const config = this.deps.holder.current();
    for (const r of config.repositories) {
      if (only && !only.includes(r.repo)) continue;
      try {
        await store.setRepoChecks(
          r.repo,
          await github.check(
            r,
            async (text, read) => {
              const built = await tryBuildPipeline(text, {
                layers: pipelineLayers(config, r),
                limits: r.pipelineLimits,
                agents: agentNames,
                readFile: read,
                source: 'check',
                grantedSecrets: grantedSecrets(config, r),
              });
              return built.ok ? null : built.error;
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
