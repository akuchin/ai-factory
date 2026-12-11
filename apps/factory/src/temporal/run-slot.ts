import type { Context } from '@temporalio/activity';
import type { PipelineCheck, ResolvedStep } from '@ai-factory/shared';
import { type AgentContext, type AgentInput, type AgentResult, agentTraits, SYNC_STEP } from '../agent/types';
import type { Store } from '../db/store';
import type { Runner, Workspace, WorkspaceSpec } from '../runner/types';
import { noRunnersText, runnerMatches } from '../runner/labels';
import type { Lease } from '../runner/pool';
import { errorMessage, log } from '../util';
import type { RunContext } from './agent-input';
import { runCheck } from './check';
import type { CheckResult, Deps } from './deps';
import type { RunControl } from './run-control';

type RunRecord = NonNullable<Awaited<ReturnType<Store['findReconnectRun']>>>;

export interface RunAttempt {
  result: AgentResult | null;
  checkResult: CheckResult | null;
  baseSha: string | null;
  runPaths?: string[];
  error: unknown;
}

export async function withRunnerSlot<T>(
  deps: Deps,
  ctx: Context,
  run: RunContext,
  control: RunControl,
  fn: (runner: Runner, lease: Lease) => Promise<T>,
  only: string | null = null,
): Promise<T> {
  const { pool, store } = deps;
  let lease: Lease | null = null;
  const repoLabels = () => deps.config.repositories.find((r) => r.repo === run.task.repo)?.runsOn ?? [];
  let shown: string | null = null;
  let writes: Promise<void> = Promise.resolve();
  const show = (text: string | null) => {
    if (text === shown) return;
    shown = text;
    if (text) control.emit('factory', { type: 'log', level: 'info', text: `${text}.` });
    writes = writes
      .then(() => store.setRunWaitingFor(run.base.runId, text))
      .catch((err) => log('run', `Cannot save the waiting text: ${errorMessage(err)}`));
  };
  try {
    control.emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
    lease = await pool.acquire(
      control.signal,
      () => {
        ctx.heartbeat({ runId: run.base.runId, line: control.line() });
        if (shown !== null) show(noRunnersText(repoLabels()));
      },
      (r) => {
        const required = agentTraits(run.agent).requiredRunnerType;
        return (
          (only === null || r.name === only) &&
          (required === null || r.type === required) &&
          runnerMatches(
            { name: r.name, labels: deps.config.runners.find((c) => c.name === r.name)?.labels ?? [] },
            repoLabels(),
          )
        );
      },
      (noMatch) => show(noMatch ? noRunnersText(repoLabels()) : null),
      only !== null,
    );
    return await fn(lease.runner, lease);
  } finally {
    await lease?.release();
    await writes;
  }
}

export async function executeInWorkspace(o: {
  runner: Runner;
  spec: WorkspaceSpec;
  agentInput: AgentInput;
  invoke: (input: AgentInput, ctx: AgentContext) => Promise<AgentResult>;
  check: PipelineCheck | null;
  control: RunControl;
  baseSha: string | null;
  branch: string;
  reconnect?: Workspace;
  keepOnShutdown: boolean;
}): Promise<Omit<RunAttempt, 'baseSha'>> {
  const { runner, agentInput, invoke, check, control } = o;
  const { emit, signal } = control;
  let result: AgentResult | null = null;
  let checkResult: CheckResult | null = null;
  try {
    const workspace = o.reconnect ?? (await runner.start(o.spec, emit, signal));
    try {
      result = await invoke(agentInput, {
        runner,
        workspace,
        emit,
        signal,
        ...(o.reconnect ? { reconnect: true } : {}),
      });
      if (check && result.outcome === 'succeeded' && !signal.aborted) {
        checkResult = await runCheck(runner, workspace, check, {
          baseSha: o.baseSha ?? '',
          branch: o.branch,
          round: agentInput.round,
          step: agentInput.step.name === SYNC_STEP ? SYNC_STEP : agentInput.step.role,
          withPaths: (agentInput.repository?.with ?? []).map((w) => w.path),
          signal,
          emit,
        });
      } else if (agentInput.step.role === 'code' && !check && result.outcome === 'succeeded') {
        emit('factory', {
          type: 'log',
          level: 'info',
          text: 'The pipeline has no check. The factory uses the result of the agent.',
        });
      }
    } finally {
      if (o.keepOnShutdown && control.reason() === 'shutdown') {
        emit('runner', { type: 'log', level: 'info', text: `Kept workspace ${workspace.id} for the reconnect.` });
      } else {
        await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
        emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
      }
    }
  } catch (error) {
    return { result, checkResult, error };
  }
  return { result, checkResult, error: null };
}

export interface Reconnect {
  run: RunRecord;
  runner: Runner;
  workspace: Workspace;
}

export async function findReconnect(
  deps: Deps,
  ctx: Context,
  taskId: number,
  step: ResolvedStep,
): Promise<Reconnect | null> {
  const { store, pool } = deps;
  const earlier = await store.previousOutcomes(taskId, step.name);
  if (!earlier.some((s) => s === 'running' || s === 'detached')) return null;
  const details = ctx.info.heartbeatDetails as { runId?: unknown } | undefined;
  const fromHeartbeat = typeof details?.runId === 'string' ? await store.getRun(details.runId) : null;
  const usable = (r: RunRecord | null): r is RunRecord =>
    !!r &&
    r.taskId === taskId &&
    r.step === step.name &&
    !!r.runner &&
    (r.state === 'running' || r.state === 'detached');
  const run = usable(fromHeartbeat) ? fromHeartbeat : await store.findReconnectRun(taskId, step.name);
  if (!run) return null;
  const runner = pool.runners.find((r) => r.name === run.runner);
  if (!runner || pool.powerState(runner.name) !== 'ready') return null;
  try {
    const found = await runner.inspect(run.id);
    if (!found.workspace) return null;
    if (!found.started) {
      await runner.remove(found.workspace);
      return null;
    }
    if (!(await store.claimDetached(run.id))) return null;
    return { run, runner, workspace: found.workspace };
  } catch (err) {
    log('run', `Cannot connect again to the run ${run.id}: ${errorMessage(err)}`);
    return null;
  }
}
