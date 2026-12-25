import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import type { PipelineCheck, ResolvedStep, RunKind } from '@ai-factory/shared';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  type AgentResult,
  agentTraits,
  BASELINE_STEP,
  SYNC_STEP,
} from '../agent/types';
import { branchOf } from '../domain/branches';
import { storedCheck } from '../task-repo';
import { log } from '../util';
import { loadSecrets, prepareRepository, type RunContext } from './agent-input';
import type { CheckRun } from './check';
import { type BaseInfo, type CheckResult, type Deps, repoOf, requireTask } from './deps';
import { openRun } from './open-run';
import { classifyAbort, makeFinish } from './run-control';
import { executeInWorkspace, type RunAttempt, withRunnerSlot } from './run-slot';
import { lockedWorkspaceSpec } from './workspace-spec';

export type CheckOutcome =
  | { ran: true; check: CheckResult; run?: CheckRun }
  | { ran: false; cause: string; check: CheckResult };

type CheckKind = Exclude<RunKind, 'agent'>;

const UNFINISHED_TITLE: Record<CheckKind, string> = {
  baseline: 'The check of the base branch did not finish',
  sync: 'The check of the merge did not finish',
};

export async function runCheckOnly(
  deps: Deps,
  input: {
    taskId: number;
    step: ResolvedStep;
    check: PipelineCheck;
    round: number;
    prRound: number;
    bases?: Record<string, BaseInfo>;
    branch?: string;
    kind: CheckKind;
  },
): Promise<CheckOutcome> {
  const { config, store, agents } = deps;
  const ctx = Context.current();
  const { taskId, round, kind } = input;
  const step: ResolvedStep = { ...input.step, name: kind === 'baseline' ? BASELINE_STEP : SYNC_STEP };
  const task = await requireTask(store, taskId);
  const repo = repoOf(config, task.repo);
  const agent = agents[step.agent];
  if (!agent) throw ApplicationFailure.nonRetryable(`The agent "${step.agent}" does not exist.`);
  if (!agentTraits(agent).usesRepository) {
    log('sync', `task ${taskId}: the agent ${agent.id} has no repository. The factory skips the check of the merge.`);
    return { ran: false, cause: 'The agent has no repository.', check: { passed: true, findings: [] } };
  }

  const open = await openRun(deps, ctx, {
    task,
    repo,
    agent,
    step,
    kind,
    round,
    prRound: input.prRound,
    model: null,
    reconnect: null,
    timeLimitAtSlot: true,
  });
  const { base, control } = open;
  const { runId } = base;
  const { emit } = control;
  try {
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
      const repository = await prepareRepository(deps, repo, task, emit, {
        scope: 'selected',
        bases: input.bases,
        branch: input.branch,
      });
      const secrets = loadSecrets(deps, repo, step, agent, emit);
      const stored = (await store.getTaskExtra(taskId)).pipeline;
      const prepare = stored?.prepare ?? null;
      const check = storedCheck(stored, input.check) ?? input.check;
      attempt = await withRunnerSlot(deps, ctx, run, control, async (runner) => {
        control.startTimeLimit();
        control.startSetup(runner.name, runner.setupSeconds);
        await store.setRunRunner(runId, runner.name);
        emit('factory', {
          type: 'log',
          level: 'info',
          text:
            kind === 'baseline'
              ? 'The check of the base branch. No agent.'
              : 'The check of the merge with the base branch. No agent.',
        });
        return executeInWorkspace({
          runner,
          kind,
          spec: await lockedWorkspaceSpec(deps, runner, run, control.signal),
          agentInput: checkInput(base, { check, prepare, secrets, repository }),
          invoke: checkInvoker(agent),
          check,
          control,
          baseSha: repository.baseSha,
          branch: input.branch ?? branchOf(task),
          keepOnShutdown: false,
        });
      });
    } catch (error) {
      attempt = { ...attempt, error };
    }
    control.stopTimeLimit();

    const finish = makeFinish(store, runId, control, Date.now() - open.startedAt, undefined);
    const verdict = await classifyAbort(step, control, attempt.error, attempt.result, finish);
    const blocking = (title: string, detail: string): CheckResult => ({
      passed: false,
      findings: [{ source: 'check', severity: 'blocking', title, detail }],
    });
    if ('done' in verdict) {
      const cause = verdict.done.error ?? verdict.done.summary;
      return { ran: false, cause, check: blocking(UNFINISHED_TITLE[kind], cause) };
    }
    const { result } = verdict;
    const prepareError = result.outcome === 'succeeded' ? null : (result.error ?? result.summary);
    const checked =
      prepareError === null
        ? (attempt.checkResult ?? { passed: true, findings: [] })
        : blocking('The prepare script failed', prepareError);
    const state = checked.passed ? 'succeeded' : 'failed';
    await finish(state, state, {
      summary: summaryOf(kind, prepareError === null, checked.passed),
      ...(checked.passed ? {} : { error: checked.findings[0]?.title }),
      findings: checked.findings,
    });
    if (prepareError !== null)
      return { ran: false, cause: `The prepare script failed: ${prepareError}`, check: checked };
    return { ran: true, check: checked, ...(attempt.checkRun ? { run: attempt.checkRun } : {}) };
  } finally {
    await open.close();
  }
}

function checkInput(
  base: RunContext['base'],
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

function summaryOf(kind: CheckKind, ran: boolean, passed: boolean): string {
  if (kind === 'baseline') {
    if (!ran) return 'The check of the base branch did not run.';
    return passed ? 'The check passed on the base branch.' : 'The check failed on the base branch.';
  }
  return passed ? 'The check passed on the merge with the base branch.' : 'The check failed on the merge.';
}
