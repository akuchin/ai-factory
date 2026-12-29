import { type PrRouteOverride, resolvePipeline, routeOverride } from '@ai-factory/shared';
import type { Task } from '../domain/task';
import type { RepoSettings } from '../config/repo-settings';
import type { PrRoundSync } from '../domain/pr';
import type { OtherPr } from '../code-host/pull-request-source';
import { errorMessage, log } from '../util';
import { type Deps, repoOf, requireTask } from './deps';
import { ignoredChecks, prTargets } from '../task-repo';
import type { SyncTaskResult } from './sync';
import { UNKNOWN_AUTHOR } from '../domain/pr';

export function checkoutPath(
  main: ReturnType<typeof repoOf>,
  prRepo: string | undefined,
  path: string | null,
): string | null {
  const dir = main.with.find((w) => w.repo === prRepo)?.path;
  return dir && path !== null ? `${dir}/${path}` : path;
}

async function readCiFailures(
  { config, store, pullRequests }: Deps,
  { main, lead, others, task }: { main: ReturnType<typeof repoOf>; lead: RepoSettings; others: OtherPr[]; task: Task },
): Promise<string | null> {
  const stored = (await store.tasks.getTaskExtra(task.id)).pipeline;
  if (!stored || resolvePipeline(stored).prChecks === 'off') return null;
  try {
    return await pullRequests.ciFailures(lead, task, others, {
      limits: config.ciFailureContext,
      ignore: ignoredChecks(stored),
    });
  } catch (err) {
    log(
      'pr',
      `task ${task.id}: warning: the factory could not read the CI checks of ${main.repo}: ${errorMessage(err)}`,
    );
    return null;
  }
}

export async function startPrRound(
  deps: Deps,
  input: { taskId: number; prRound: number; reviewIds: number[] },
): Promise<{ reviewers: string[]; comments: number; override: PrRouteOverride | null; conflictMark: boolean }> {
  const { config, store, pullRequests } = deps;
  const task = await requireTask(store, input.taskId);
  const main = repoOf(config, task.repo);
  const { lead, others } = prTargets(main, task.prRepo, task.withPrs);
  const round = await pullRequests.round(lead, task, input.reviewIds, others);
  round.comments = round.comments.map((c) => ({ ...c, path: checkoutPath(main, c.prRepo, c.path) }));
  const known = new Set(round.reviews.map((r) => r.id));
  for (const id of input.reviewIds) {
    if (!known.has(id)) round.reviews.push({ id, author: UNKNOWN_AUTHOR, body: '', url: null, submittedAt: null });
  }
  const override = routeOverride(round.reviews.map((r) => r.body));
  const ciFailures = await readCiFailures(deps, { main, lead, others, task });
  await store.prs.startPrRound(task.id, input.prRound, round, override, ciFailures);
  const reviewers = [...new Set(round.reviews.map((r) => r.author))];
  log(
    'pr',
    `task ${task.id}: PR round ${input.prRound} for the review of ${reviewers.join(', ')}, ` +
      `${round.comments.length} threads${override ? `, the reviewer set the route "${override}"` : ''}.`,
  );
  return { reviewers, comments: round.comments.length, override, conflictMark: task.prConflictBase !== null };
}

export async function startCiRound(
  deps: Deps,
  input: { taskId: number; prRound: number; names: string[] | null },
): Promise<{ started: boolean; names: string[] }> {
  const { config, store } = deps;
  const task = await requireTask(store, input.taskId);
  const main = repoOf(config, task.repo);
  const { lead, others } = prTargets(main, task.prRepo, task.withPrs);
  const ciFailures = await readCiFailures(deps, { main, lead, others, task });
  const names = input.names ?? task.prChecksFailed ?? [];
  if (!ciFailures) return { started: false, names };
  await store.prs.startCiRound(task.id, input.prRound, ciFailures, names);
  log('pr', `task ${task.id}: CI round ${input.prRound} for the failed checks ${names.join(', ')}.`);
  return { started: true, names };
}

export async function hasNoPrChecks(deps: Deps, input: { taskId: number }): Promise<boolean> {
  const { config, store, pullRequests } = deps;
  try {
    const task = await requireTask(store, input.taskId);
    const main = repoOf(config, task.repo);
    const { lead, others } = prTargets(main, task.prRepo, task.withPrs);
    const stored = (await store.tasks.getTaskExtra(task.id)).pipeline;
    return (await pullRequests.checks(lead, task, others, ignoredChecks(stored))).result === 'none';
  } catch (err) {
    log('pr', `task ${input.taskId}: warning: the first read of the CI checks failed: ${errorMessage(err)}`);
    return false;
  }
}

export async function setPrChecksMark(deps: Deps, input: { taskId: number; names: string[] | null }): Promise<void> {
  await deps.store.prs.setPrChecksMark(input.taskId, input.names);
}

export function prRoundSync(sync: SyncTaskResult): PrRoundSync {
  let check: PrRoundSync['check'] = 'none';
  if (sync.check) check = sync.check.passed ? 'passed' : 'failed';
  return {
    result: sync.result === 'up_to_date' ? 'no_new_commits' : sync.result,
    note: sync.note,
    check,
    repos: sync.repos.map((r) => ({ repo: r.repo, baseBranch: r.baseBranch, files: r.conflictFiles })),
  };
}

export async function savePrRoundSync(
  { store }: Deps,
  input: { taskId: number; prRound: number; sync: SyncTaskResult },
): Promise<void> {
  await store.prs.setPrRoundSync(input.taskId, input.prRound, prRoundSync(input.sync));
}
