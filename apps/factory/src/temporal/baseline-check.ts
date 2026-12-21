import { type Finding, resolvePipeline } from '@ai-factory/shared';
import { agentTraits } from '../agent/types';
import { runCheckOnly } from './agent-step';
import { baseOf, type Deps, forTask, repoOf, requireTask } from './deps';

const TAIL_LINES = 50;

export interface BaselineCheckInput {
  taskId: number;
  force: boolean;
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
  const base = await baseOf(mirror, repo, task);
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

  if (!input.force) {
    const row = await store.getBaselineCheck(repo.repo, base.baseSha);
    if (row) return answer(row, true, 'The result of an earlier check of this base commit.');
  }

  const run = await runCheckOnly(deps, {
    taskId: task.id,
    step: pipeline.code,
    check: pipeline.check,
    round: 0,
    prRound: 0,
    bases: { [repo.repo]: base },
    branch: `ai-factory/baseline-${task.id}`,
    baseline: true,
  });
  const row = {
    repo: repo.repo,
    baseSha: base.baseSha,
    passed: run.passed,
    findings: run.findings.map((f) => ({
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
