import { findRepo } from '../config/select';
import type { Context } from '@temporalio/activity';
import type { PipelineCheck, ResolvedStep, RunKind } from '@ai-factory/shared';
import type { AgentContext, AgentInput, AgentResult } from '../agent/types';
import type { Store } from '../db/store';
import { type Runner, removeLimit, type Workspace, type WorkspaceSpec } from '../runner/types';
import { lowDiskText, noRunnersText, runnerMatches } from '../runner/labels';
import type { Lease } from '../runner/pool';
import { errorMessage, log } from '../util';
import type { RunContext } from './agent-input';
import { type CheckRun, runCheckDetailed } from './check';
import type { CheckResult, Deps } from './deps';
import type { RunControl } from './run-control';

type RunRecord = NonNullable<Awaited<ReturnType<Store['runs']['findReconnectRun']>>>;

export interface RunAttempt {
  result: AgentResult | null;
  checkResult: CheckResult | null;
  checkRun?: CheckRun;
  baseSha: string | null;
  runPaths?: string[];
  error: unknown;
}

export interface SlotRequest {
  labels: string[];
  requiredType: string | null;
  only?: string | null;
  signal: AbortSignal;
  heartbeat: () => void;
  onWaiting: (text: string | null) => void;
}

export async function withSlot<T>(
  { pool, config }: Pick<Deps, 'pool' | 'config'>,
  o: SlotRequest,
  fn: (runner: Runner, lease: Lease) => Promise<T>,
): Promise<T> {
  const only = o.only ?? null;
  let shown = false;
  let lowDisk = '';
  const lease = await pool.acquire(
    o.signal,
    (lowRunners) => {
      o.heartbeat();
      if (shown) return o.onWaiting(noRunnersText(o.labels));
      const text = lowRunners.length ? lowDiskText(lowRunners) : '';
      if (text !== lowDisk) o.onWaiting(text || null);
      lowDisk = text;
    },
    (r) =>
      (only === null || r.name === only) &&
      (o.requiredType === null || r.type === o.requiredType) &&
      runnerMatches({ name: r.name, labels: config.runners.find((c) => c.name === r.name)?.labels ?? [] }, o.labels),
    (noMatch) => {
      shown = noMatch;
      o.onWaiting(noMatch ? noRunnersText(o.labels) : null);
    },
    only !== null,
  );
  if (lowDisk) o.onWaiting(null);
  try {
    return await fn(lease.runner, lease);
  } finally {
    await lease.release();
  }
}

export async function withRunnerSlot<T>(
  deps: Deps,
  ctx: Context,
  run: RunContext,
  control: RunControl,
  fn: (runner: Runner, lease: Lease) => Promise<T>,
  only: string | null = null,
): Promise<T> {
  const { store } = deps;
  let shown: string | null = null;
  let writes: Promise<void> = Promise.resolve();
  const show = (text: string | null) => {
    if (text === shown) return;
    shown = text;
    if (text) control.emit('factory', { type: 'log', level: 'info', text: `${text}.` });
    writes = writes
      .then(() => store.runs.setRunWaitingFor(run.base.runId, text))
      .catch((err) => log('run', `Cannot save the waiting text: ${errorMessage(err)}`));
  };
  try {
    control.emit('factory', { type: 'log', level: 'info', text: `Waiting for a free runner slot.` });
    return await withSlot(
      deps,
      {
        labels: findRepo(deps.config, run.task.repo)?.runsOn ?? [],
        requiredType: run.agent.requiredRunnerType,
        only,
        signal: control.signal,
        heartbeat: () => ctx.heartbeat(control.heartbeatDetails()),
        onWaiting: show,
      },
      fn,
    );
  } finally {
    await writes;
  }
}

export async function executeInWorkspace(o: {
  runner: Runner;
  kind: RunKind;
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
  let checkRun: CheckRun | undefined;
  try {
    const workspace = o.reconnect ?? (await runner.start(o.spec, emit, signal, control.setupPhase));
    if (!agentInput.repository) control.endSetup();
    try {
      result = await invoke(agentInput, {
        runner,
        workspace,
        emit,
        signal,
        waitForLog: control.waitForLog,
        saveLog: control.saveLog,
        onSetup: control.setupPhase,
        ...(o.reconnect ? { reconnect: true } : {}),
      });
      if (check && result.outcome === 'succeeded' && !signal.aborted) {
        const detailed = await runCheckDetailed(runner, workspace, check, {
          baseSha: o.baseSha ?? '',
          branch: o.branch,
          round: agentInput.round,
          step: o.kind === 'agent' ? agentInput.step.role : agentInput.step.name,
          withPaths: (agentInput.repository?.with ?? []).map((w) => w.path),
          signal,
          emit,
          waitForLog: control.waitForLog,
        });
        checkResult = { passed: detailed.passed, findings: detailed.findings };
        checkRun = detailed.run;
      } else if (agentInput.step.role === 'code' && !check && result.outcome === 'succeeded') {
        emit('factory', {
          type: 'log',
          level: 'info',
          text: 'The pipeline has no check. The factory uses the result of the agent.',
        });
      }
    } finally {
      if (o.keepOnShutdown && (control.reason() === 'shutdown' || control.reason() === 'log_conflict')) {
        emit('runner', { type: 'log', level: 'info', text: `Kept workspace ${workspace.id} for the reconnect.` });
      } else {
        const limit = control.reason() === 'setup_limit' ? removeLimit() : undefined;
        try {
          await runner.remove(workspace, limit);
          emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
        } catch (err) {
          log('runner', `remove failed: ${errorMessage(err)}`);
          emit('runner', {
            type: 'log',
            level: 'warn',
            text: `Cannot remove workspace ${workspace.id}: ${errorMessage(err)}`,
          });
        }
      }
    }
  } catch (error) {
    return { result, checkResult, checkRun, error };
  }
  return { result, checkResult, checkRun, error: null };
}

export interface Reconnect {
  run: RunRecord;
  runner: Runner;
  workspace: Workspace;
  pausedMs: number;
}

export async function findReconnect(
  deps: Deps,
  ctx: Context,
  taskId: number,
  step: ResolvedStep,
): Promise<Reconnect | null> {
  const { store, pool } = deps;
  const earlier = await store.runs.previousOutcomes(taskId, step.name);
  if (!earlier.some((s) => s === 'running' || s === 'detached')) return null;
  const details = ctx.info.heartbeatDetails as { runId?: unknown; pausedMs?: unknown } | undefined;
  const fromHeartbeat = typeof details?.runId === 'string' ? await store.runs.getRun(details.runId) : null;
  const usable = (r: RunRecord | null): r is RunRecord =>
    !!r &&
    r.taskId === taskId &&
    r.step === step.name &&
    !!r.runner &&
    (r.state === 'running' || r.state === 'detached');
  const run = usable(fromHeartbeat) ? fromHeartbeat : await store.runs.findReconnectRun(taskId, step.name);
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
    if (!(await store.runs.claimDetached(run.id))) return null;
    const pausedMs = details?.runId === run.id && typeof details.pausedMs === 'number' ? details.pausedMs : 0;
    return { run, runner, workspace: found.workspace, pausedMs };
  } catch (err) {
    log('run', `Cannot connect again to the run ${run.id}: ${errorMessage(err)}`);
    return null;
  }
}
