import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { type Finding, resolvePipeline } from '@ai-factory/shared';
import { agentTraits } from '../agent/types';
import { abortableSleep } from '../util';
import { runCheckOnly } from './check-step';
import { baseOf, type Deps, forTask, repoOf, requireTask } from './deps';
import { CHECK_NOT_RUN_FAILURE } from './failures';

const TAIL_LINES = 50;

export interface BaselineCheckInput {
  taskId: number;
  force: boolean;
  early?: boolean;
}

const SLOT_POLL_MS = 1000;

async function waitForSpecSlot({ store }: Pick<Deps, 'store'>, taskId: number): Promise<void> {
  const ctx = Context.current();
  try {
    while (!(await store.hasSpecRunner(taskId))) {
      ctx.heartbeat();
      await abortableSleep(SLOT_POLL_MS, ctx.cancellationSignal);
    }
  } catch (err) {
    if (!ctx.cancellationSignal.aborted) throw err;
    if (ctx.cancellationDetails?.cancelRequested) throw new CancelledFailure('Stopped by a person.');
    throw ApplicationFailure.retryable('The worker stopped during the wait.', 'WorkerShutdown');
  }
}

export interface BaselineCheckResult {
  result: 'passed' | 'failed' | 'skipped';
  cached: boolean;
  baseSha: string;
  baseBranch: string;
  checkedAt: string | null;
  findings: Finding[];
  logTail: string[];
  note: string;
}

const skipped = (note: string): BaselineCheckResult => ({
  result: 'skipped',
  cached: false,
  baseSha: '',
  baseBranch: '',
  checkedAt: null,
  findings: [],
  logTail: [],
  note,
});

export async function runBaselineCheck(allDeps: Deps, input: BaselineCheckInput): Promise<BaselineCheckResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, agents, redactor } = deps;
  const stored = (await store.getTaskExtra(task.id)).pipeline;
  if (!stored) return skipped('The task has no pipeline.');
  const pipeline = resolvePipeline(stored);
  const agent = agents[pipeline.code.agent];
  if (!pipeline.check) return skipped('The pipeline has no check.');
  if (!agent || !agentTraits(agent).usesRepository) return skipped('The code agent has no repository.');

  const repo = repoOf(config, task.repo);
  let base = await baseOf(mirror, repo, task);
  const answer = (
    row: {
      passed: boolean;
      findings: Finding[];
      logTail: string[];
      checkedAt: Date;
    },
    cached: boolean,
    note: string,
  ): BaselineCheckResult => ({
    result: row.passed ? 'passed' : 'failed',
    cached,
    baseSha: base.baseSha,
    baseBranch: base.baseBranch,
    checkedAt: row.checkedAt.toISOString(),
    findings: row.findings,
    logTail: row.logTail,
    note,
  });

  const earlier = async () => {
    const row = input.force ? null : await store.getBaselineCheck(repo.repo, base.baseSha);
    return row ? answer(row, true, 'The result of an earlier check of this base commit.') : null;
  };
  const cached = await earlier();
  if (cached) return cached;
  if (input.early) {
    await waitForSpecSlot(deps, task.id);
    base = await baseOf(mirror, repo, task);
    const meanwhile = await earlier();
    if (meanwhile) return meanwhile;
  }

  const run = await runCheckOnly(deps, {
    taskId: task.id,
    step: pipeline.code,
    check: pipeline.check,
    round: 0,
    prRound: 0,
    bases: { [repo.repo]: base },
    branch: `ai-factory/baseline-${task.id}`,
    kind: 'baseline',
  });
  if (!run.ran) {
    const message = `The check of the base branch did not run. Base: ${base.baseBranch} (${base.baseSha.slice(0, 7)}). ${run.cause}`;
    throw ApplicationFailure.nonRetryable(redactor.redact(message), CHECK_NOT_RUN_FAILURE);
  }
  const row = {
    repo: repo.repo,
    baseSha: base.baseSha,
    passed: run.check.passed,
    findings: run.check.findings.map((f) => ({
      ...f,
      title: redactor.redact(f.title),
      ...(f.detail === undefined ? {} : { detail: redactor.redact(f.detail) }),
    })),
    logTail: (run.run?.tail ?? []).slice(-TAIL_LINES).map((l) => redactor.redact(l)),
    seconds: run.run?.seconds ?? 0,
    checkedAt: new Date(),
  };
  await store.setBaselineCheck(row);
  return answer(row, false, 'The factory ran the check on the base commit.');
}
