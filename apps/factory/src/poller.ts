import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdReusePolicy,
  type Client,
} from "@temporalio/client";
import type { Config } from "./config";
import type { Store } from "./db/store";
import type { GitHubClient } from "./github/github";
import { taskWorkflow } from "./temporal/workflows";
import { errorMessage, log } from "./util";

export const workflowIdFor = (repo: string, issue: number) =>
  `task:${repo}#${issue}`;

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
    const run = () =>
      void this.pollAll().catch((err) => log("poller", errorMessage(err)));
    run();
    this.timer = setInterval(run, this.config.pollIntervalSeconds * 1000);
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
          log("poller", `${repo.repo}: ${errorMessage(err)}`);
          await this.store
            .setRepoPoll(repo.repo, errorMessage(err))
            .catch((e) =>
              log(
                "poller",
                `${repo.repo}: cannot save the poll result: ${errorMessage(e)}`,
              ),
            );
        }
        // A problem with one PR does not stop the poll of the issues.
        await this.followPrs(repo).catch((err) =>
          log("poller", `${repo.repo}: PR follow-up: ${errorMessage(err)}`),
        );
      }
      await this.store.notify("repositories");
    } finally {
      this.running = false;
    }
  }

  private async pollRepo(repo: Config["repositories"][number]): Promise<void> {
    const issues = await this.github.listLabeledIssues(repo);
    let changed = await this.store.syncLabelPresence(
      repo.repo,
      issues.map((i) => i.number),
    );
    for (const issue of issues) {
      const workflowId = workflowIdFor(repo.repo, issue.number);
      // The database decides if a task exists. Temporal removes closed workflows after the retention period.
      const task = await this.store.ensureTask(repo.repo, issue, workflowId);
      if (!task.labeledAt) await this.readLabelTime(repo, issue.number, task);
      if (task.workflowStarted) continue;
      try {
        await this.temporal.workflow.start(taskWorkflow, {
          taskQueue: this.config.temporal.taskQueue,
          workflowId,
          // The database keeps one task for each issue. A closed workflow of a removed task can start again.
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          // The workflow reads the pipeline of the repository in its first activity.
          args: [{ taskId: task.id }],
        });
        log(
          "poller",
          `Started task ${task.id} for ${repo.repo}#${issue.number}`,
        );
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      }
      await this.store.markWorkflowStarted(task.id);
      changed = true;
    }
    if (changed) await this.store.notify("tasks");
  }

  /**
   * The lead time starts when a person adds the label, not when the poller sees it.
   * The factory reads the time one time for each task. Without a "labeled" event, the task creation time is used.
   * After an error, the next poll tries again.
   */
  private async readLabelTime(
    repo: Config["repositories"][number],
    issue: number,
    task: { id: number; createdAt: Date },
  ): Promise<void> {
    try {
      const at = await this.github.labeledAt(repo, issue, task.createdAt);
      await this.store.setLabeledAt(task.id, at ?? task.createdAt);
    } catch (err) {
      log(
        "poller",
        `${repo.repo}#${issue}: cannot read the label time: ${errorMessage(err)}`,
      );
    }
  }

  /** After pr_ready, the factory follows the PR until it merges or closes. The lead time ends at the merge. */
  private async followPrs(repo: Config["repositories"][number]): Promise<void> {
    let changed = false;
    for (const pr of await this.store.listFollowedPrs(repo.repo)) {
      try {
        const end = await this.github.pullRequestEnd(repo, pr.prNumber);
        if (!end.mergedAt && !end.closedAt) continue;
        await this.store.setPrEnd(pr.taskId, end);
        log(
          "poller",
          `${repo.repo}: PR #${pr.prNumber} of task ${pr.taskId} ${end.mergedAt ? "merged" : "closed with no merge"}`,
        );
        changed = true;
      } catch (err) {
        log("poller", `${repo.repo}: PR #${pr.prNumber}: ${errorMessage(err)}`);
      }
    }
    if (changed) await this.store.notify("tasks");
  }
}
