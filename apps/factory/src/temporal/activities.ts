import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import {
  type EventBody,
  type EventSource,
  type Finding,
  type PipelineStep,
  type RunOutcome,
  TASK_STATE_INFO,
  type TaskState,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { Agent, AgentResult, RepositoryInput } from '../agent/types';
import type { Config } from '../config';
import type { Store } from '../db/store';
import { Redactor, RunEventLog, runLogPath } from '../events/log';
import type { GitMirror } from '../git/mirror';
import type { GitHubClient } from '../github/github';
import { prBody } from '../github/pr';
import type { RunnerPool } from '../runner/pool';
import { errorMessage, log } from '../util';

export interface StepResult {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
}

export interface Deps {
  config: Config;
  store: Store;
  github: GitHubClient;
  mirror: GitMirror;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
}

/** The task branch of an issue. */
export const branchFor = (issueNumber: number) => `factory/${issueNumber}`;

const dec = new TextDecoder();

type AbortReason = 'stop' | 'shutdown' | 'time_limit' | 'cost_limit';

/** Adds a final "interrupted" event to the logs of runs that a stopped factory left open. */
export function closeInterruptedLogs(paths: string[], redactor: Redactor): void {
  for (const path of paths) {
    const taskId = Number(basename(dirname(path)));
    const runId = basename(path, '.jsonl');
    new RunEventLog(path, taskId, runId, redactor).emit('factory', {
      type: 'run.finished',
      outcome: 'interrupted',
      durationMs: 0,
      usage: ZERO_USAGE,
      error: 'The factory stopped during the run. Temporal starts the step again.',
    });
  }
}

export function createActivities(deps: Deps) {
  const { config, store, github, mirror, pool, agents, redactor } = deps;
  const taskUrl = (taskId: number) => `${config.publicUrl.replace(/\/$/, '')}/tasks/${taskId}`;
  const repoOf = (repo: string) => {
    const r = config.repositories.find((x) => x.repo === repo);
    if (!r) throw ApplicationFailure.nonRetryable(`The repository ${repo} is not in factory.yaml.`);
    return r;
  };

  /** Sets the status label and adds a comment on a failure. A GitHub error does not stop the task. */
  async function publishStatus(taskId: number, state: TaskState, error?: string): Promise<void> {
    if (!github.write) return;
    const task = await store.getTask(taskId);
    if (!task) return;
    const repo = repoOf(task.repo);
    const label = TASK_STATE_INFO[state].label;
    try {
      if (task.statusLabel !== label) {
        await github.setStatusLabel(repo, task.issueNumber, label);
        await store.setStatusLabel(taskId, label);
      }
      if (state === 'failed') {
        await github.comment(
          repo,
          task.issueNumber,
          `AI Factory: the task failed.\n\n> ${(error ?? 'No detail.').replace(/\n/g, '\n> ')}\n\nThe task page has the log and a "Retry" button: ${taskUrl(taskId)}`,
        );
      }
    } catch (err) {
      log('github', `task ${taskId}: cannot publish the status "${state}": ${errorMessage(err)}`);
    }
  }

  return {
    async recordState(input: {
      taskId: number;
      state: TaskState;
      step: string | null;
      round: number;
      note?: string;
      error?: string;
    }): Promise<void> {
      await store.setTaskState(input.taskId, { ...input, final: TASK_STATE_INFO[input.state].final });
      // The PR activity publishes "pr_ready" with the PR link.
      if (input.state !== 'pr_ready') await publishStatus(input.taskId, input.state, input.error);
    },

    /**
     * Pushes the task branch and opens the PR. With github.write: false, or with no branch
     * (the simulated agent), it only records what a real run would do.
     */
    async openPullRequest(input: { taskId: number; draft: boolean; findings: Finding[] }): Promise<{ note: string }> {
      const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
      const notes = input.findings.length - blocking;
      const task = await store.getTask(input.taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${input.taskId} does not exist.`);

      if (!github.write || !task.branch) {
        const why = !task.branch ? 'no task branch' : 'GitHub writes are off';
        const note = input.draft
          ? `Simulated draft PR (${why}). Open findings: ${blocking}. Review notes: ${notes}.`
          : `Simulated PR (${why}). Review notes: ${notes}.`;
        log('pr', `task ${input.taskId}: ${note}`);
        return { note };
      }

      const repo = repoOf(task.repo);
      const { defaultBranch } = await mirror.fetch(repo);
      await mirror.push(repo, task.branch);
      const commits = await mirror.log(repo.repo, `refs/remotes/origin/${defaultBranch}`, task.branch);
      const runs = await store.listRuns(task.id);
      const lastCode = runs.filter((r) => r.role === 'code' && r.state === 'succeeded').at(-1);
      const pr = await github.upsertPullRequest(repo, {
        head: task.branch,
        base: defaultBranch,
        title: task.title,
        draft: input.draft,
        body: prBody({
          issueNumber: task.issueNumber,
          taskUrl: taskUrl(task.id),
          draft: input.draft,
          codeSummary: lastCode?.summary ?? null,
          findings: input.findings,
          spec: await store.latestSpec(task.id),
          commits,
        }),
      });
      await store.setTaskPr(task.id, pr.number, pr.url);
      try {
        await github.setStatusLabel(repo, task.issueNumber, TASK_STATE_INFO.pr_ready.label);
        await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
        if (pr.created) {
          await github.comment(
            repo,
            task.issueNumber,
            `AI Factory opened ${input.draft ? 'a draft PR' : 'a PR'}: ${pr.url}\n\nTask page: ${taskUrl(task.id)}`,
          );
        }
      } catch (err) {
        log('github', `task ${task.id}: cannot publish the PR status: ${errorMessage(err)}`);
      }
      const note = `${input.draft ? 'Draft PR' : 'PR'} #${pr.number}. Open findings: ${input.draft ? blocking : 0}. Review notes: ${notes}.`;
      log('pr', `task ${task.id}: ${note} ${pr.url}`);
      return { note };
    },

    /** One agent run in one workspace. */
    async runAgentStep(input: { taskId: number; step: PipelineStep; round: number; findings: Finding[] }): Promise<StepResult> {
      const ctx = Context.current();
      const { taskId, step, round } = input;

      const task = await store.getTask(taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
      const repo = repoOf(task.repo);
      const environment = repo.environment ? config.environments[repo.environment] : undefined;
      const agent = agents[step.agent];
      if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);

      closeInterruptedLogs(await store.markInterrupted(taskId, step.name), redactor);
      const previousOutcomes = await store.previousOutcomes(taskId, step.name);

      // Each run reads the current issue text. The factory saves the text that the run used.
      const issue = await github.issueSnapshot(repo, task.issueNumber);

      const runId = randomUUID();
      const logPath = runLogPath(config.dataDir, taskId, runId);
      const events = new RunEventLog(logPath, taskId, runId, redactor);
      const attempt = previousOutcomes.length + 1;
      await store.startRun({ id: runId, taskId, step: step.name, role: step.role, round, attempt, agent: agent.id, issueSnapshot: issue, logPath });

      const started = Date.now();
      const abort = new AbortController();
      let reason: AbortReason | null = null;
      const stopWith = (r: AbortReason) => {
        if (!abort.signal.aborted) {
          reason = r;
          abort.abort(r);
        }
      };
      ctx.cancellationSignal.addEventListener('abort', () =>
        stopWith(ctx.cancellationDetails?.cancelRequested ? 'stop' : 'shutdown'),
      );
      const heartbeat = setInterval(() => ctx.heartbeat({ runId }), 2000);
      const timeLimit = setTimeout(() => stopWith('time_limit'), step.maxSeconds * 1000);

      let lastUsage: Usage = ZERO_USAGE;
      const emit = (source: EventSource, body: EventBody) => {
        events.emit(source, body);
        if (body.type === 'usage') {
          lastUsage = body.usage;
          if (body.usage.costUsd > step.maxCostUsd) stopWith('cost_limit');
        }
      };

      let result: AgentResult | null = null;
      let thrown: unknown = null;
      let lease: Awaited<ReturnType<RunnerPool['acquire']>> | null = null;
      try {
        // The factory gets the repository from GitHub. The container gets only a bundle and no GitHub token.
        let repository: RepositoryInput | undefined;
        if (agent.needsRepository) {
          const { defaultBranch, baseSha } = await mirror.fetch(repo);
          const branch = branchFor(task.issueNumber);
          const branchTip = await mirror.tip(repo.repo, branch);
          const refs = [`refs/remotes/origin/${defaultBranch}`, ...(branchTip ? [`refs/heads/${branch}`] : [])];
          const bundle = await mirror.bundle(repo.repo, refs);
          repository = { bundle, defaultBranch, baseSha, branch, branchTip, gitAuthor: config.gitAuthor };
          emit('factory', {
            type: 'log',
            level: 'info',
            text: `Repository: ${defaultBranch} at ${baseSha.slice(0, 7)}, branch ${branch} ${
              branchTip ? `at ${branchTip.slice(0, 7)}` : '(new)'
            }. Bundle: ${(bundle.length / 1024 / 1024).toFixed(1)} MB.`,
          });
        }

        emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
        lease = await pool.acquire(
          abort.signal,
          () => ctx.heartbeat({ runId }),
          (r) => (agent.needsRepository ? r.type === 'docker' : true),
        );
        const runner = lease.runner;
        await store.setRunRunner(runId, runner.name);
        emit('factory', { type: 'run.started', step: step.name, role: step.role, agent: agent.id, runner: runner.name, round, attempt });

        const checkpoint = await store.latestCheckpoint(taskId);
        const spec = step.role === 'spec' ? null : await store.latestSpec(taskId);
        emit('factory', {
          type: 'log',
          level: 'info',
          text: `Input: issue text, ${checkpoint ? `checkpoint v${checkpoint.version}` : 'no checkpoint'}, ${
            spec ? `spec v${spec.version}` : 'no spec'
          }${input.findings.length ? `, ${input.findings.length} findings` : ''}.`,
        });

        const workspace = await runner.start(
          {
            taskId,
            runId,
            image: environment?.image ?? agent.defaultImage,
            env: {},
            volumes: environment?.volumes ?? [],
          },
          emit,
        );
        try {
          result = await agent.run(
            {
              taskId,
              runId,
              step,
              round,
              attempt,
              previousOutcomes,
              issue,
              checkpoint: checkpoint?.content ?? null,
              findings: input.findings,
              spec: spec?.content ?? null,
              repository,
            },
            { runner, workspace, emit, signal: abort.signal },
          );
        } finally {
          await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
          emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
        }
      } catch (err) {
        thrown = err;
      } finally {
        clearInterval(heartbeat);
        clearTimeout(timeLimit);
        await lease?.release();
      }

      const durationMs = Date.now() - started;
      const finish = async (
        state: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
        outcome: RunOutcome | 'interrupted',
        r: { summary?: string; error?: string; findings?: Finding[]; usage?: Usage },
      ) => {
        const usage = r.usage ?? lastUsage;
        await store.finishRun(runId, { state, summary: r.summary, error: r.error, findings: r.findings ?? [], usage, durationMs });
        emit('factory', { type: 'run.finished', outcome, durationMs, usage, error: r.error });
      };

      const why = reason as AbortReason | null;
      if (why === 'stop') {
        await finish('cancelled', 'cancelled', { error: 'Stopped by a person.' });
        throw new CancelledFailure('Stopped by a person.');
      }
      if (why === 'shutdown') {
        await finish('interrupted', 'interrupted', { error: 'The factory stopped during the run.' });
        throw ApplicationFailure.retryable('The worker stopped during the run.', 'WorkerShutdown');
      }
      if (why === 'time_limit' || why === 'cost_limit') {
        const error =
          why === 'time_limit'
            ? `The step went above the time limit of ${step.maxSeconds} s.`
            : `The step went above the cost limit of $${step.maxCostUsd}.`;
        // The factory saves nothing from a run above a limit.
        await finish('failed', 'failed', { error });
        return { step: step.name, outcome: 'failed', summary: error, findings: [], error };
      }
      if (thrown || !result) {
        // An infrastructure error. Temporal starts the step again.
        await finish('failed', 'failed', { error: `Infrastructure error: ${errorMessage(thrown)}` });
        throw thrown;
      }

      // A blocked code run keeps its commits: the person decides about the spec later.
      const keepsWork = result.outcome === 'succeeded' || result.outcome === 'blocked';
      try {
        if (keepsWork && result.branchBundle) {
          const branch = branchFor(task.issueNumber);
          const head = await mirror.importBranch(task.repo, result.branchBundle, branch);
          await store.setTaskBranch(taskId, branch, head);
          emit('factory', { type: 'log', level: 'info', text: `Took the commits of the agent: ${branch} is at ${head.slice(0, 7)}.` });
        }
        const specFile = result.outputs['out/spec.md'];
        if (result.outcome === 'succeeded' && step.role === 'spec' && specFile) {
          const version = await store.saveSpec(taskId, runId, dec.decode(specFile));
          emit('factory', { type: 'log', level: 'info', text: `Saved spec v${version}.` });
        }
      } catch (err) {
        await finish('failed', 'failed', { error: `Cannot save the result: ${errorMessage(err)}` });
        throw err;
      }

      if (result.outcome === 'succeeded' && result.checkpoint) {
        const version = await store.saveCheckpoint(taskId, runId, result.checkpoint);
        emit('factory', { type: 'log', level: 'info', text: `Saved checkpoint v${version}.` });
      }
      await finish(result.outcome === 'succeeded' ? 'succeeded' : 'failed', result.outcome, {
        summary: result.summary,
        error: result.error,
        findings: result.findings,
        usage: result.usage,
      });
      return { step: step.name, outcome: result.outcome, summary: result.summary, findings: result.findings, error: result.error };
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
