import type { AuthorsMode } from './config';
import type { ConfigHolder } from './config-holder';
import type { Store } from './db/store';
import type { CodeHost } from './code-host/code-host';
import { startReloadTimer } from './reload-timer';
import { checkRepository, type diagnoseRepository } from './repo-diagnosis';
import type { Tracker } from './tracker/tracker';
import { errorMessage, log } from './util';

interface RepoCheckerDeps {
  holder: ConfigHolder;
  store: { repositories: Pick<Store['repositories'], 'setRepoChecks'> };
  tracker: Tracker;
  codeHost: CodeHost;
  agentNames: () => string[];
  diagnose?: typeof diagnoseRepository;
}

export class RepoChecker {
  private current: Promise<void> | null = null;
  private stopTimer: (() => void) | null = null;
  private readonly warned = new Set<string>();

  constructor(private readonly deps: RepoCheckerDeps) {
    deps.holder.onReplace(() => this.warned.clear());
  }

  start(): void {
    this.stop();
    void this.checkAll();
    this.stopTimer = startReloadTimer(
      this.deps.holder,
      (c) => c.checkIntervalSeconds,
      () => void this.checkAll(),
    );
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }

  async checkRepos(repos: string[]): Promise<void> {
    await this.current?.catch(() => undefined);
    return this.checkAll(repos);
  }

  checkAll(only?: string[]): Promise<void> {
    if (this.current) return this.current;
    const p: Promise<void> = this.run(only).finally(() => {
      if (this.current === p) this.current = null;
    });
    this.current = p;
    return p;
  }

  private warnPublicAny(repo: string, authors: AuthorsMode, isPrivate: boolean): void {
    if (authors !== 'any' || isPrivate || this.warned.has(repo)) return;
    this.warned.add(repo);
    log(
      'checks',
      `${repo}: authors: any on a public repository. Each person can write a comment that goes to the agent, and the author can change the issue text after the label.`,
    );
  }

  private async run(only?: string[]): Promise<void> {
    const { store, tracker, codeHost, agentNames, diagnose } = this.deps;
    const config = this.deps.holder.current();
    for (const r of config.repositories) {
      if (only && !only.includes(r.repo)) continue;
      try {
        await store.repositories.setRepoChecks(
          r.repo,
          await checkRepository({ tracker, codeHost, agentNames, diagnose }, config, r, (isPrivate) =>
            this.warnPublicAny(r.repo, r.authors, isPrivate),
          ),
        );
      } catch (err) {
        log('checks', `${r.repo}: ${errorMessage(err)}`);
      }
    }
  }
}
