import { randomUUID } from 'node:crypto';
import type { Context } from '@temporalio/activity';
import { type ResolvedStep, type RunKind, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import type { RepoConfig } from '../config';
import { STOPPED_RUN_ERROR } from '../db/runs';
import type { Task } from '../domain/task';
import { RunLogConflictError } from '../db/run-logs';
import type { Redactor } from '../events/log';
import type { RunLogArchive } from '../events/run-log-archive';
import { type RunLog, RunLogWriter } from '../events/run-log-writer';
import { errorMessage, log } from '../util';
import type { RunContext } from './agent-input';
import type { Deps } from './deps';
import { type RunControl, startControl } from './run-control';
import type { Reconnect } from './run-slot';
import { taskIssue } from './story';
import { withHeartbeat } from './with-heartbeat';

const CONFLICT_TRIES = 3;

export async function closeInterruptedLogs(
  runs: { runId: string; taskId: number }[],
  o: { store: Pick<Deps['store'], 'runLogs'>; redactor: Redactor; archive?: RunLogArchive },
): Promise<void> {
  for (const run of runs) {
    for (let tried = 0; tried < CONFLICT_TRIES; tried++) {
      const position = await o.store.runLogs.position(run.runId);
      if (tried > 0 && !position) break;
      if (!position?.finished) {
        const writer = new RunLogWriter(o.store.runLogs, { ...run, redactor: o.redactor, seq: position?.lastSeq });
        writer.emit('factory', {
          type: 'run.finished',
          outcome: 'interrupted',
          durationMs: 0,
          usage: ZERO_USAGE,
          error: `${STOPPED_RUN_ERROR} Temporal starts the step again.`,
        });
        try {
          await writer.flush();
        } catch (err) {
          if (err instanceof RunLogConflictError) continue;
          throw err;
        }
      }
      o.archive?.start(run.taskId, run.runId);
      break;
    }
  }
}

export interface OpenRun {
  base: RunContext['base'];
  control: RunControl;
  startedAt: number;
  close: () => Promise<void>;
}

export async function openRun(
  deps: Deps,
  ctx: Context,
  o: {
    task: Task;
    repo: RepoConfig;
    agent: Agent;
    step: ResolvedStep;
    kind: RunKind;
    round: number;
    prRound: number;
    model: string | null;
    reconnect: Reconnect | null;
    timeLimitAtSlot?: boolean;
  },
): Promise<OpenRun> {
  const { store, redactor, archive } = deps;
  const { task, step, round, reconnect } = o;
  const taskId = task.id;
  if (!reconnect) {
    const interrupted = await store.runs.markInterrupted(taskId, step.name);
    await withHeartbeat(() => closeInterruptedLogs(interrupted, deps));
  }
  const previousOutcomes = await store.runs.previousOutcomes(taskId, step.name);
  if (reconnect) previousOutcomes.pop();
  const issue = await taskIssue(deps, o.repo, task);

  const runId = reconnect?.run.id ?? randomUUID();
  const position = reconnect ? await store.runLogs.position(runId) : null;
  const events = new RunLogWriter(store.runLogs, { taskId, runId, redactor, seq: position?.lastSeq });
  let ended = position?.finished ?? false;
  const runLog: RunLog = {
    emit: (source, body) => {
      ended ||= body.type === 'run.finished';
      events.emit(source, body);
    },
    flush: () => events.flush(),
    waitForLog: () => events.waitForLog(),
    onConflict: (listener) => events.onConflict(listener),
  };
  const attempt = reconnect?.run.attempt ?? previousOutcomes.length + 1;
  if (!reconnect)
    await store.runs.startRun({
      id: runId,
      taskId,
      step: step.name,
      role: step.role,
      kind: o.kind,
      round,
      prRound: o.prRound,
      attempt,
      agent: o.agent.id,
      modelTier: step.model,
      model: o.model,
      issueSnapshot: issue,
    });
  const startedAt = reconnect ? Date.parse(reconnect.run.startedAt) : Date.now();
  const control = startControl(
    ctx,
    step,
    runLog,
    runId,
    reconnect ? { startedAt, loggedLine: position?.lastStreamLine ?? 0, pausedMs: reconnect.pausedMs } : undefined,
    o.timeLimitAtSlot,
  );
  return {
    base: { taskId, runId, step, round, attempt, previousOutcomes, issue },
    control,
    startedAt,
    async close() {
      await control.saveLog().catch((err) => log('run', `run ${runId}: ${errorMessage(err)}`));
      control.dispose();
      if (!ended) return;
      void events.flush().then(
        () => archive?.start(taskId, runId),
        () => undefined,
      );
    },
  };
}
