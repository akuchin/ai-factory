import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import type { Context } from '@temporalio/activity';
import { type ResolvedStep, type RunKind, ZERO_USAGE } from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import type { RepoConfig } from '../config';
import { STOPPED_RUN_ERROR } from '../db/runs';
import type { Task } from '../domain/task';
import { endsFinished, lastStreamLine, type Redactor, RunEventLog, runLogPath } from '../events/log';
import { archiveRunLog } from '../events/run-log-store';
import type { ObjectStore } from '../storage/object-store';
import type { RunContext } from './agent-input';
import type { Deps } from './deps';
import { type RunControl, startControl } from './run-control';
import type { Reconnect } from './run-slot';
import { taskIssue } from './story';

export async function closeInterruptedLogs(
  paths: string[],
  redactor: Redactor,
  objects: ObjectStore | undefined,
): Promise<void> {
  for (const path of paths) {
    const taskId = Number(basename(dirname(path)));
    const runId = basename(path, '.jsonl');
    new RunEventLog(path, taskId, runId, redactor).emit('factory', {
      type: 'run.finished',
      outcome: 'interrupted',
      durationMs: 0,
      usage: ZERO_USAGE,
      error: `${STOPPED_RUN_ERROR} Temporal starts the step again.`,
    });
    await archiveRunLog(objects, { path, taskId, runId }, redactor);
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
  const { config, store, redactor, objects } = deps;
  const { task, step, round, reconnect } = o;
  const taskId = task.id;
  if (!reconnect) await closeInterruptedLogs(await store.runs.markInterrupted(taskId, step.name), redactor, objects);
  const previousOutcomes = await store.runs.previousOutcomes(taskId, step.name);
  if (reconnect) previousOutcomes.pop();
  const issue = await taskIssue(deps, o.repo, task);

  const runId = reconnect?.run.id ?? randomUUID();
  const logPath = runLogPath(config.dataDir, taskId, runId);
  const events = new RunEventLog(logPath, taskId, runId, redactor);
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
      logPath,
    });
  const startedAt = reconnect ? Date.parse(reconnect.run.startedAt) : Date.now();
  const control = startControl(
    ctx,
    step,
    events,
    runId,
    reconnect ? { startedAt, loggedLine: lastStreamLine(logPath), pausedMs: reconnect.pausedMs } : undefined,
    o.timeLimitAtSlot,
  );
  return {
    base: { taskId, runId, step, round, attempt, previousOutcomes, issue },
    control,
    startedAt,
    async close() {
      control.dispose();
      if (endsFinished(logPath)) await archiveRunLog(objects, { path: logPath, taskId, runId }, redactor);
    },
  };
}
