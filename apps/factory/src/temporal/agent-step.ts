import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { type PipelineCheck, type PipelineStep, type ResolvedStep, resolveStep, ZERO_USAGE } from '@ai-factory/shared';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  type AgentResult,
  agentTraits,
  SYNC_STEP,
} from '../agent/types';
import { STOPPED_RUN_ERROR } from '../db/runs';
import { branchOf } from '../domain/branches';
import { type Redactor, RunEventLog, runLogPath } from '../events/log';
import type { Runner, WorkspaceSpec } from '../runner/types';
import { noRunnersText, runnerMatches } from '../runner/labels';
import type { Lease } from '../runner/pool';
import { errorMessage, log } from '../util';
import {
  buildAgentInput,
  collectInputs,
  describeInput,
  inputParts,
  specModeOf,
  loadSecrets,
  prepareRepository,
  type RunContext,
} from './agent-input';
import { runCheck } from './check';
import {
  type CheckResult,
  type CodeStepResult,
  type Deps,
  repoOf,
  requireTask,
  type SpecStepResult,
  type StepInput,
  type StepResult,
  type TriageStepResult,
} from './deps';
import { isCodeInput } from './step-roles';
import { taskIssue } from './story';
import { classifyAbort, makeFinish, type RunControl, startControl } from './run-control';
import { keepsWork, persistResult, readEvidence, type SavedResult } from './step-result';

interface RunAttempt {
  result: AgentResult | null;
  checkResult: CheckResult | null;
  baseSha: string | null;
  /** null: no error. */
  error: unknown;
}

export function closeInterruptedLogs(paths: string[], redactor: Redactor): void {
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
  }
}

/** The caller owns the timers. */
async function withRunnerSlot<T>(
  deps: Deps,
  ctx: Context,
  run: RunContext,
  control: RunControl,
  fn: (runner: Runner, lease: Lease) => Promise<T>,
): Promise<T> {
  const { pool, store } = deps;
  let lease: Lease | null = null;
  // The labels come from the current configuration at each call: a reload can add the missing label.
  const repoLabels = () => deps.config.repositories.find((r) => r.repo === run.task.repo)?.runsOn ?? [];
  let shown: string | null = null;
  // One write at a time keeps the order of the writes: the last text must win.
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
        ctx.heartbeat({ runId: run.base.runId });
        // The text follows the labels while no runner matches: a reload can change them.
        if (shown !== null) show(noRunnersText(repoLabels()));
      },
      (r) => {
        const required = agentTraits(run.agent).requiredRunnerType;
        return (
          (required === null || r.type === required) &&
          runnerMatches(
            { name: r.name, labels: deps.config.runners.find((c) => c.name === r.name)?.labels ?? [] },
            repoLabels(),
          )
        );
      },
      (noMatch) => show(noMatch ? noRunnersText(repoLabels()) : null),
    );
    return await fn(lease.runner, lease);
  } finally {
    await lease?.release();
    await writes;
  }
}

async function executeInWorkspace(o: {
  runner: Runner;
  spec: WorkspaceSpec;
  agentInput: AgentInput;
  invoke: (input: AgentInput, ctx: AgentContext) => Promise<AgentResult>;
  check: PipelineCheck | null;
  control: RunControl;
  baseSha: string | null;
  branch: string;
}): Promise<Omit<RunAttempt, 'baseSha'>> {
  const { runner, agentInput, invoke, check, control } = o;
  const { emit, signal } = control;
  let result: AgentResult | null = null;
  let checkResult: CheckResult | null = null;
  try {
    const workspace = await runner.start(o.spec, emit, signal);
    try {
      result = await invoke(agentInput, { runner, workspace, emit, signal });
      if (check && result.outcome === 'succeeded' && !signal.aborted) {
        checkResult = await runCheck(runner, workspace, check, {
          baseSha: o.baseSha ?? '',
          branch: o.branch,
          round: agentInput.round,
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
      await runner.remove(workspace).catch((err) => log('runner', `remove failed: ${errorMessage(err)}`));
      emit('runner', { type: 'log', level: 'info', text: `Removed workspace ${workspace.id}.` });
    }
  } catch (error) {
    return { result, checkResult, error };
  }
  return { result, checkResult, error: null };
}

/** It does not throw: the caller needs the parts that were ready before an error. */
async function runInSlot(deps: Deps, ctx: Context, run: RunContext, control: RunControl): Promise<RunAttempt> {
  const { input, task, repo, agent, base } = run;
  const { emit } = control;
  let baseSha: string | null = null;
  let attempt: Omit<RunAttempt, 'baseSha'> = { result: null, checkResult: null, error: null };
  try {
    const repository = agentTraits(agent).usesRepository ? await prepareRepository(deps, repo, task, emit) : undefined;
    baseSha = repository?.baseSha ?? null;
    const secrets = loadSecrets(deps, repo, base.step, agent, emit);
    attempt = await withRunnerSlot(deps, ctx, run, control, async (runner, lease) => {
      await deps.store.setRunRunner(base.runId, runner.name);
      emit('factory', {
        type: 'run.started',
        step: base.step.name,
        role: base.step.role,
        agent: agent.id,
        runner: runner.name,
        round: base.round,
        attempt: base.attempt,
        modelTier: run.modelTier,
        model: run.model,
      });
      const inputs = await collectInputs(deps, run, baseSha, emit);
      emit('factory', { type: 'log', level: 'info', text: describeInput(inputParts(inputs, input)) });
      const environment = repo.environment ? deps.config.environments[repo.environment] : undefined;
      const spec: WorkspaceSpec = {
        taskId: base.taskId,
        runId: base.runId,
        image: environment?.image ?? agent.defaultImage,
        env: {},
        volumes: environment?.volumes ?? [],
        docker: environment?.docker ?? false,
      };
      const outcome = await executeInWorkspace({
        runner,
        spec,
        agentInput: buildAgentInput(run, inputs, secrets, repository),
        invoke: (i, c) => agent.run(i, c),
        check: inputs.check,
        control,
        baseSha,
        branch: branchOf(task),
      });
      if (outcome.error && !control.signal.aborted) {
        const evicted = await lease.checkPower();
        if (evicted) return { ...outcome, error: new Error(`${evicted} ${errorMessage(outcome.error)}`) };
      }
      return outcome;
    });
  } catch (error) {
    return { ...attempt, baseSha, error };
  }
  return { ...attempt, baseSha };
}

function stepResult(
  step: PipelineStep,
  result: AgentResult,
  saved: SavedResult,
  checkResult: CheckResult | null,
  usesRepository: boolean,
): StepResult {
  const common = {
    step: step.name,
    outcome: result.outcome,
    summary: result.summary,
    findings: saved.findings,
    error: result.error,
  };
  switch (step.role) {
    case 'spec':
    case 'plan': {
      const spec: SpecStepResult = {
        ...common,
        specVersion: saved.specVersion,
        mermaidErrors: saved.specVersion !== undefined ? saved.mermaidErrors.length : undefined,
        openQuestions: saved.specVersion !== undefined ? (saved.questions?.length ?? null) : undefined,
      };
      return step.role === 'plan' && result.plan ? { ...spec, planStories: result.plan.stories.length } : spec;
    }
    case 'code': {
      const noCommits =
        usesRepository &&
        keepsWork(result) &&
        !result.branchBundle &&
        Object.keys(result.withBundles ?? {}).length === 0;
      return {
        ...common,
        checkFailed: checkResult ? !checkResult.passed : undefined,
        ...(noCommits ? { noCommits: true } : {}),
      } satisfies CodeStepResult;
    }
    case 'triage':
      return { ...common, ...(saved.prRoute ? { prRoute: saved.prRoute } : {}) } satisfies TriageStepResult;
    default:
      return common;
  }
}

export async function runAgentStep(deps: Deps, input: StepInput): Promise<StepResult> {
  const { config, store, agents, redactor } = deps;
  const ctx = Context.current();
  const { taskId, round } = input;
  // A retry of an activity that an old workflow scheduled reads the old input, which can have a step with no model.
  const step = resolveStep(input.step);

  const task = await requireTask(store, taskId);
  const repo = repoOf(config, task.repo);
  const agent = agents[step.agent];
  if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);

  closeInterruptedLogs(await store.markInterrupted(taskId, step.name), redactor);
  const previousOutcomes = await store.previousOutcomes(taskId, step.name);

  // Each run reads the current issue text. The factory saves the text that the run used.
  const issue = await taskIssue(deps, repo, task);

  const runId = randomUUID();
  const logPath = runLogPath(config.dataDir, taskId, runId);
  const events = new RunEventLog(logPath, taskId, runId, redactor);
  const attemptNumber = previousOutcomes.length + 1;
  const modelTier = step.model;
  const model = agent.modelFor(modelTier);
  await store.startRun({
    id: runId,
    taskId,
    step: step.name,
    role: step.role,
    round,
    prRound: input.prRound ?? 0,
    attempt: attemptNumber,
    agent: agent.id,
    modelTier,
    model,
    issueSnapshot: issue,
    logPath,
  });

  const started = Date.now();
  const control = startControl(ctx, step, events, runId);
  try {
    const base = { taskId, runId, step, round, attempt: attemptNumber, previousOutcomes, issue };
    const attempt = await runInSlot(deps, ctx, { input, task, repo, agent, base, modelTier, model }, control);
    control.stopTimeLimit();

    const finish = makeFinish(store, runId, control, Date.now() - started, attempt.result?.model);
    const verdict = await classifyAbort(step, control, attempt.error, attempt.result, finish);
    if ('done' in verdict) return verdict.done;
    const { result } = verdict;

    let saved: SavedResult;
    try {
      saved = await persistResult(deps, {
        task,
        repo,
        step,
        runId,
        result,
        checkResult: attempt.checkResult,
        baseSha: attempt.baseSha,
        prReviewRound: isCodeInput(input) && input.prReview && input.prRound ? input.prRound : null,
        prRound: input.prRound ?? 0,
        splitCheck: specModeOf(input) === 'split',
        emit: control.emit,
      });
    } catch (err) {
      await finish('failed', 'failed', { error: `Cannot save the result: ${errorMessage(err)}` });
      throw err;
    }

    if (keepsWork(result) && result.checkpoint) {
      const version = await store.saveCheckpoint(taskId, runId, result.checkpoint);
      control.emit('factory', { type: 'log', level: 'info', text: `Saved checkpoint v${version}.` });
    }
    await finish(result.outcome === 'succeeded' ? 'succeeded' : 'failed', result.outcome, {
      summary: result.summary,
      error: result.error,
      findings: saved.findings,
      usage: result.usage,
      evidence: readEvidence(deps, result, step.role),
    });
    return stepResult(step, result, saved, attempt.checkResult, agentTraits(agent).usesRepository);
  } finally {
    control.dispose();
  }
}

/**
 * The check of the merge commits of the sync before a push: setup, prepare, and the check in one workspace, with the
 * agent of the code step in its no-agent mode. The run shows on the task page as the step "sync". It does not throw
 * for a failed prepare or check: they are blocking findings of the result.
 */
export async function runCheckOnly(
  deps: Deps,
  input: { taskId: number; step: ResolvedStep; check: PipelineCheck; round: number; prRound: number },
): Promise<CheckResult> {
  const { config, store, agents } = deps;
  const ctx = Context.current();
  const { taskId, round } = input;
  const step: ResolvedStep = { ...input.step, name: SYNC_STEP };
  const task = await requireTask(store, taskId);
  const repo = repoOf(config, task.repo);
  const agent = agents[step.agent];
  if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);
  if (!agentTraits(agent).usesRepository) {
    log('sync', `task ${taskId}: the agent ${agent.id} has no repository. The factory skips the check of the merge.`);
    return { passed: true, findings: [] };
  }

  const { runId, attemptNumber, previousOutcomes, issue, events } = await startCheckRun(deps, {
    task,
    repo,
    agent,
    step,
    round,
    prRound: input.prRound,
  });

  const started = Date.now();
  const control = startControl(ctx, step, events, runId);
  const { emit } = control;
  try {
    const base = { taskId, runId, step, round, attempt: attemptNumber, previousOutcomes, issue };
    const run: RunContext = {
      input: { taskId, step, round, prRound: input.prRound, findings: [] },
      task,
      repo,
      agent,
      base,
      modelTier: step.model,
      model: null,
    };
    let attempt: Omit<RunAttempt, 'baseSha'> = { result: null, checkResult: null, error: null };
    try {
      const repository = await prepareRepository(deps, repo, task, emit);
      const secrets = loadSecrets(deps, repo, step, agent, emit);
      const prepare = (await store.getTaskExtra(taskId)).pipeline?.prepare ?? null;
      attempt = await withRunnerSlot(deps, ctx, run, control, async (runner) => {
        await store.setRunRunner(runId, runner.name);
        emit('factory', { type: 'log', level: 'info', text: 'The check of the merge with the base branch. No agent.' });
        const environment = repo.environment ? config.environments[repo.environment] : undefined;
        return executeInWorkspace({
          runner,
          spec: {
            taskId,
            runId,
            image: environment?.image ?? agent.defaultImage,
            env: {},
            volumes: environment?.volumes ?? [],
            docker: environment?.docker ?? false,
          },
          agentInput: checkInput(base, { check: input.check, prepare, secrets, repository }),
          invoke: checkInvoker(agent),
          check: input.check,
          control,
          baseSha: repository.baseSha,
          branch: branchOf(task),
        });
      });
    } catch (error) {
      attempt = { ...attempt, error };
    }
    control.stopTimeLimit();

    const finish = makeFinish(store, runId, control, Date.now() - started, undefined);
    const verdict = await classifyAbort(step, control, attempt.error, attempt.result, finish);
    const blocking = (title: string, detail: string): CheckResult => ({
      passed: false,
      findings: [{ source: 'check', severity: 'blocking', title, detail }],
    });
    // classifyAbort already wrote the end of the run.
    if ('done' in verdict)
      return blocking('The check of the merge did not finish', verdict.done.error ?? verdict.done.summary);
    const { result } = verdict;
    const checked =
      result.outcome !== 'succeeded'
        ? blocking('The prepare script failed', result.error ?? result.summary)
        : (attempt.checkResult ?? { passed: true, findings: [] });
    const state = checked.passed ? 'succeeded' : 'failed';
    await finish(state, state, {
      summary: checked.passed
        ? 'The check passed on the merge with the base branch.'
        : 'The check failed on the merge.',
      ...(checked.passed ? {} : { error: checked.findings[0]?.title }),
      findings: checked.findings,
    });
    return checked;
  } finally {
    control.dispose();
  }
}

async function startCheckRun(
  deps: Deps,
  o: {
    task: Awaited<ReturnType<typeof requireTask>>;
    repo: ReturnType<typeof repoOf>;
    agent: Agent;
    step: ResolvedStep;
    round: number;
    prRound: number;
  },
) {
  const { config, store, redactor } = deps;
  const { task, repo, agent, step, round } = o;
  const taskId = task.id;
  closeInterruptedLogs(await store.markInterrupted(taskId, SYNC_STEP), redactor);
  const previousOutcomes = await store.previousOutcomes(taskId, SYNC_STEP);
  const issue = await taskIssue(deps, repo, task);
  const runId = randomUUID();
  const logPath = runLogPath(config.dataDir, taskId, runId);
  const events = new RunEventLog(logPath, taskId, runId, redactor);
  const attemptNumber = previousOutcomes.length + 1;
  await store.startRun({
    id: runId,
    taskId,
    step: SYNC_STEP,
    role: step.role,
    round,
    prRound: o.prRound,
    attempt: attemptNumber,
    agent: agent.id,
    modelTier: step.model,
    model: null,
    issueSnapshot: issue,
    logPath,
  });

  return { runId, attemptNumber, previousOutcomes, issue, events };
}

type CheckBase = Pick<AgentInput, 'taskId' | 'runId' | 'step' | 'round' | 'attempt' | 'previousOutcomes' | 'issue'>;

function checkInput(
  base: CheckBase,
  o: {
    check: PipelineCheck;
    prepare: AgentInput['prepare'];
    secrets: AgentInput['secrets'];
    repository: AgentInput['repository'];
  },
): AgentInput {
  return {
    ...base,
    checkpoint: null,
    findings: [],
    spec: null,
    comments: [],
    problem: null,
    specBase: null,
    instruction: null,
    check: { script: o.check.script },
    prepare: o.prepare,
    secrets: o.secrets,
    repository: o.repository,
  };
}

function checkInvoker(agent: Agent): (input: AgentInput, ctx: AgentContext) => Promise<AgentResult> {
  const prepareForCheck = agent.prepareForCheck;
  return prepareForCheck ? (i, c) => prepareForCheck.call(agent, i, c) : (i, c) => agent.run(i, c);
}
