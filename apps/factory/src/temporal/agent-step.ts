import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { type PipelineStep, type ResolvedStep, resolvePipeline, resolveStep, writesSpec } from '@ai-factory/shared';
import { type AgentResult, failedResult } from '../agent/types';
import { checkNeededRepos } from '../agent/contract';
import { branchOf } from '../domain/branches';
import { lockedWorkspaceSpec } from './workspace-spec';
import { errorMessage } from '../util';
import {
  buildAgentInput,
  collectInputs,
  sendComments,
  describeInput,
  inputParts,
  loadMcp,
  loadSecrets,
  prepareRepository,
  type RunContext,
} from './agent-input';
import { specModeOf } from './role-inputs';
import { type CheckResult, type Deps, repoOf, requireTask } from './deps';
import type { CodeStepResult, SpecStepResult, StepInput, StepResult, TriageStepResult } from './step-types';
import { isCodeInput } from './step-roles';
import { openRun } from './open-run';
import { attachIssueFiles } from './issue-attachments';
import { executeInWorkspace, findReconnect, type Reconnect, type RunAttempt, withRunnerSlot } from './run-slot';
import { classifyAbort, makeFinish, type RunControl } from './run-control';
import { keepEvidence } from './screenshots';
import { keepsWork, persistResult, type SavedResult, taskTips } from './step-result';

async function runInSlot(
  deps: Deps,
  ctx: Context,
  run: RunContext,
  control: RunControl,
  reconnect: Reconnect | null,
): Promise<RunAttempt> {
  const { input, task, repo, agent, base } = run;
  const { emit } = control;
  let baseSha: string | null = null;
  let runPaths: string[] = [];
  let attempt: Omit<RunAttempt, 'baseSha'> = { result: null, checkResult: null, error: null };
  try {
    const repository = agent.usesRepository
      ? await prepareRepository(deps, repo, task, emit, { scope: writesSpec(base.step.role) ? 'all' : 'selected' })
      : undefined;
    baseSha = repository?.baseSha ?? null;
    runPaths = (repository?.with ?? []).map((w) => w.path);
    const secrets = loadSecrets(deps, repo, base.step, agent, emit);
    const mcp = loadMcp(deps, repo, base.step, agent, emit);
    attempt = await withRunnerSlot(
      deps,
      ctx,
      run,
      control,
      async (runner, lease) => {
        if (!reconnect) control.startSetup(runner.name, runner.setupSeconds);
        if (reconnect) {
          deps.pool.unhold(base.runId);
          emit('factory', { type: 'log', level: 'info', text: `Connected again to the run on ${runner.name}.` });
        } else {
          await deps.store.runs.setRunRunner(base.runId, runner.name);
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
        }
        const note = isCodeInput(input) && input.scriptsNote;
        if (note) emit('factory', { type: 'log', level: 'warn', text: note });
        const comments = await sendComments(deps, run, emit);
        const inputs = await collectInputs(deps, run, baseSha, comments);
        const attachments =
          !reconnect && agent.usesWorkspaceInputs
            ? await attachIssueFiles(deps, repo, task, base.issue, emit, control.signal)
            : null;
        emit('factory', {
          type: 'log',
          level: 'info',
          text: describeInput(inputParts({ ...inputs, attachments }, input)),
        });
        const spec = await lockedWorkspaceSpec(deps, runner, run, control.signal);
        const outcome = await executeInWorkspace({
          runner,
          kind: 'agent',
          spec,
          agentInput: buildAgentInput(run, inputs, secrets, mcp, repository, attachments),
          invoke: (i, c) => agent.run(i, c),
          check: inputs.check,
          control,
          baseSha,
          branch: branchOf(task),
          reconnect: reconnect?.workspace,
          keepOnShutdown: true,
        });
        if (outcome.error && !control.signal.aborted) {
          const evicted = await lease.checkPower();
          if (evicted) return { ...outcome, error: new Error(`${evicted} ${errorMessage(outcome.error)}`) };
        }
        return outcome;
      },
      reconnect?.runner.name ?? null,
    );
  } catch (error) {
    return { ...attempt, baseSha, runPaths, error };
  }
  return { ...attempt, baseSha, runPaths };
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
    ...(result.neededRepos ? { neededRepos: result.neededRepos } : {}),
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

async function checkAsk(
  deps: Deps,
  o: {
    task: Awaited<ReturnType<typeof requireTask>>;
    repo: ReturnType<typeof repoOf>;
    step: ResolvedStep;
    runId: string;
    result: AgentResult;
    runPaths: string[];
    control: RunControl;
  },
): Promise<AgentResult> {
  const { result } = o;
  if (result.outcome !== 'needs_repos') return result;
  const stored = (await deps.store.tasks.getTaskExtra(o.task.id)).pipeline;
  const checked = checkNeededRepos(result.outputs['out/repos.json'], {
    role: o.step.role,
    withSelection: stored ? resolvePipeline(stored).withSelection : 'all',
    withPaths: o.repo.with.map((w) => w.path),
    runPaths: o.runPaths,
  });
  if (!checked.ok)
    return failedResult(checked.error, { usage: result.usage, outputs: result.outputs, model: result.model });
  o.control.emit('factory', {
    type: 'log',
    level: 'info',
    text: `The agent asks for the repositories ${checked.repos.join(', ')}. The factory adds them to the task and starts the run again.`,
  });
  return { ...result, neededRepos: checked.repos };
}

export async function runAgentStep(deps: Deps, input: StepInput): Promise<StepResult> {
  const { config, store, agents } = deps;
  const ctx = Context.current();
  const { taskId } = input;
  const step = resolveStep(input.step);

  const task = await requireTask(store, taskId);
  const repo = repoOf(config, task.repo);
  const agent = agents[step.agent];
  if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);

  const reconnect = await findReconnect(deps, ctx, taskId, step);
  const model = agent.modelFor(step.model);
  const open = await openRun(deps, ctx, {
    task,
    repo,
    agent,
    step,
    kind: 'agent',
    round: input.round,
    prRound: input.prRound ?? 0,
    model,
    reconnect,
  });
  const { base, control } = open;
  const { runId } = base;
  try {
    const attempt = await runInSlot(
      deps,
      ctx,
      { input, task, repo, agent, base, modelTier: step.model, model },
      control,
      reconnect,
    );
    control.stopTimeLimit();

    const finish = makeFinish(store, runId, control, Date.now() - open.startedAt, attempt.result?.model);
    const verdict = await classifyAbort(step, control, attempt.error, attempt.result, finish, () =>
      store.runs.detachRun(runId),
    );
    if ('done' in verdict) return verdict.done;
    const result = await checkAsk(deps, {
      task,
      repo,
      step,
      runId,
      result: verdict.result,
      runPaths: attempt.runPaths ?? [],
      control,
    });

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
      const version = await store.runs.saveCheckpoint(taskId, runId, result.checkpoint);
      control.emit('factory', { type: 'log', level: 'info', text: `Saved checkpoint v${version}.` });
    }
    await finish(result.outcome === 'succeeded' ? 'succeeded' : 'failed', result.outcome, {
      summary: result.summary,
      error: result.error,
      ...(result.neededRepos ? { neededRepos: result.neededRepos } : {}),
      findings: saved.findings,
      usage: result.usage,
      evidence: await keepEvidence(deps, { taskId, result, role: step.role, emit: control.emit }),
    });
    const { usesRepository } = agent;
    const stepped = stepResult(step, result, saved, attempt.checkResult, usesRepository);
    return step.role === 'code' && usesRepository ? { ...stepped, tips: await taskTips(deps, task, repo) } : stepped;
  } finally {
    await open.close();
  }
}
