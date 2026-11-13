import { WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy, type Client } from '@temporalio/client';
import { defaultPipeline } from '@ai-factory/shared';
import type { Config } from './config';
import type { Store } from './db/store';
import type { GitHubClient } from './github/github';
import { taskWorkflow } from './temporal/workflows';
import { errorMessage, log } from './util';

export const workflowIdFor = (repo: string, issue: number) => `task:${repo}#${issue}`;

/**
 * Polls GitHub and creates one task for each issue with the label.
 * It is a timer in the factory process, not a workflow.
 */
export class Poller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly github: GitHubClient,
    private readonly temporal: Client,
  ) {}

  start(): void {
    void this.pollAll();
    this.timer = setInterval(() => void this.pollAll(), this.config.pollIntervalSeconds * 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async pollAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const repo of this.config.repositories) {
        try {
          await this.pollRepo(repo);
          await this.store.setRepoPoll(repo.repo, null);
        } catch (err) {
          log('poller', `${repo.repo}: ${errorMessage(err)}`);
          await this.store.setRepoPoll(repo.repo, errorMessage(err));
        }
      }
      await this.store.notify('repositories');
    } finally {
      this.running = false;
    }
  }

  private async pollRepo(repo: Config['repositories'][number]): Promise<void> {
    const issues = await this.github.listLabeledIssues(repo);
    let changed = await this.store.syncLabelPresence(repo.repo, issues.map((i) => i.number));
    for (const issue of issues) {
      const workflowId = workflowIdFor(repo.repo, issue.number);
      // The database decides if a task exists. Temporal removes closed workflows after the retention period.
      const task = await this.store.ensureTask(repo.repo, issue, workflowId);
      if (task.workflowStarted) continue;
      try {
        await this.temporal.workflow.start(taskWorkflow, {
          taskQueue: this.config.temporal.taskQueue,
          workflowId,
          // The database keeps one task for each issue. A closed workflow of a removed task can start again.
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          args: [{ taskId: task.id, pipeline: defaultPipeline(this.config.agent) }],
        });
        log('poller', `Started task ${task.id} for ${repo.repo}#${issue.number}`);
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      }
      await this.store.markWorkflowStarted(task.id);
      changed = true;
    }
    if (changed) await this.store.notify('tasks');
  }
}
