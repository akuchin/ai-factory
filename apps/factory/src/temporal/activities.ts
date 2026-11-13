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
import type { Agent, AgentResult } from '../agent/types';
import type { Config } from '../config';
import type { Store } from '../db/store';
import { Redactor, RunEventLog, runLogPath } from '../events/log';
import type { GitHubReader } from '../github/github';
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
  github: GitHubReader;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
}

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
  const { config, store, github, pool, agents, redactor } = deps;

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
    },

    /** Stage 1 opens no PR. It records what a real run would do. */
    async openPullRequest(input: { taskId: number; draft: boolean; findings: Finding[] }): Promise<{ note: string }> {
      const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
      const notes = input.findings.length - blocking;
      const note = input.draft
        ? `Simulated draft PR. Open findings: ${blocking}. Review notes: ${notes}.`
        : `Simulated PR. Review notes: ${notes}.`;
      log('pr', `task ${input.taskId}: ${note}`);
      return { note };
    },

    /** One agent run in one workspace. */
    async runAgentStep(input: { taskId: number; step: PipelineStep; round: number; findings: Finding[] }): Promise<StepResult> {
      const ctx = Context.current();
      const { taskId, step, round } = input;

      const task = await store.getTask(taskId);
      if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
      const repo = config.repositories.find((r) => r.repo === task.repo);
      if (!repo) throw ApplicationFailure.nonRetryable(`The repository ${task.repo} is not in factory.yaml.`);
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
        emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
        lease = await pool.acquire(abort.signal, () => ctx.heartbeat({ runId }));
        const runner = lease.runner;
        await store.setRunRunner(runId, runner.name);
        emit('factory', { type: 'run.started', step: step.name, role: step.role, agent: agent.id, runner: runner.name, round, attempt });

        const checkpoint = await store.latestCheckpoint(taskId);
        emit('factory', {
          type: 'log',
          level: 'info',
          text: checkpoint ? `Input: issue text, checkpoint v${checkpoint.version}.` : 'Input: issue text, no checkpoint.',
        });

        const workspace = await runner.start({ taskId, runId, image: 'factory/agent:simulated', env: {} }, emit);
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
