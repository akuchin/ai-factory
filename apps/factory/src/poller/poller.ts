import type { Client } from '@temporalio/client';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import type { CodeHost } from '../github/code-host';
import type { PullRequestSource } from '../github/pr-source';
import { startReloadTimer } from '../reload-timer';
import type { Tracker } from '../tracker/tracker';
import { errorMessage, log } from '../util';
import { IssueIntake } from './issue-intake';
import { PrFollower } from './pr-follower';

export class Poller {
  private stopTimer: (() => void) | null = null;
  private running = false;
  private readonly intake: IssueIntake;
  private readonly follower: PrFollower;

  constructor(
    private readonly holder: ConfigHolder,
    private readonly store: Store,
    tracker: Tracker,
    pullRequests: PullRequestSource,
    temporal: Client,
    codeHost: CodeHost,
  ) {
    this.intake = new IssueIntake(store, tracker, temporal, codeHost);
    this.follower = new PrFollower(holder, store, tracker, pullRequests, temporal);
  }

  start(): void {
    const run = () => void this.pollAll().catch((err) => log('poller', errorMessage(err)));
    this.stop();
    run();
    this.stopTimer = startReloadTimer(this.holder, (c) => c.pollIntervalSeconds, run);
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }

  async pollAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const config = this.holder.current();
      for (const repo of config.repositories) {
        try {
          await this.intake.poll(repo, config);
          await this.store.repositories.setRepoPoll(repo.repo, null);
        } catch (err) {
          log('poller', `${repo.repo}: ${errorMessage(err)}`);
          await this.store.repositories
            .setRepoPoll(repo.repo, errorMessage(err))
            .catch((e) => log('poller', `${repo.repo}: cannot save the poll result: ${errorMessage(e)}`));
        }
        await this.follower
          .follow(repo)
          .catch((err) => log('poller', `${repo.repo}: PR follow-up: ${errorMessage(err)}`));
      }
    } finally {
      this.running = false;
    }
  }
}
