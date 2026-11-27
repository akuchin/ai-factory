import { Context } from '@temporalio/activity';
import type { Finding, PipelineCheck, ResolvedStep } from '@ai-factory/shared';
import { type MirrorRepo, originRef, type SyncResult } from '../git/mirror';
import { log } from '../util';
import { runCheckOnly } from './agent-step';
import { HEARTBEAT_INTERVAL_MS } from './heartbeat';
import { baseOf, type Deps, forTask, repoOf, requireTask, taskSettings } from './deps';

interface SyncTaskInput {
  taskId: number;
  step: ResolvedStep;
  check: PipelineCheck | null;
  round: number;
  prRound: number;
  checkedMerges?: string[];
}

export interface SyncTaskResult {
  result: 'up_to_date' | 'merged' | 'conflict';
  note: string;
  check: { passed: boolean; findings: Finding[] } | null;
  repos: SyncRepo[];
  merges?: string[];
}

export interface SyncRepo {
  repo: string;
  baseBranch: string;
  baseSha: string;
  conflictFiles: string[];
}

interface Target {
  settings: MirrorRepo;
  baseBranch: string;
}

const describe = (repo: string, multi: boolean, text: string) => (multi ? `${repo}: ${text}` : text);

export async function syncTaskBranch(allDeps: Deps, input: SyncTaskInput): Promise<SyncTaskResult> {
  const heartbeat = setInterval(() => Context.current().heartbeat(), HEARTBEAT_INTERVAL_MS);
  try {
    return await sync(allDeps, input);
  } finally {
    clearInterval(heartbeat);
  }
}

async function sync(allDeps: Deps, input: SyncTaskInput): Promise<SyncTaskResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost, mirror } = deps;
  const withBranches = await store.listTaskRepos(task.id);
  const branch = task.branch ?? withBranches[0]?.branch ?? null;
  if (!codeHost.write || !branch) {
    return { result: 'up_to_date', note: 'No sync with the base branch: no push.', check: null, repos: [] };
  }

  const repo = repoOf(config, task.repo);
  const settings: MirrorRepo[] = [
    ...(task.branch ? [repo] : []),
    ...repo.with.filter((w) => withBranches.some((x) => x.repo === w.repo)),
  ];
  const targets: Target[] = [];
  for (const s of settings) {
    const { baseBranch } = await baseOf(mirror, s, task);
    targets.push({ settings: { repo: s.repo, auth: s.auth }, baseBranch });
  }
  const multi = targets.length > 1;
  const author = taskSettings(deps, task).gitAuthor;
  const syncAll = (dryRun: boolean) =>
    Promise.all(
      targets.map(async (t) => ({
        t,
        r: await mirror.syncWithBase(t.settings.repo, {
          baseRef: originRef(t.baseBranch),
          branch,
          message: `Merge ${t.baseBranch} into ${branch}`,
          author,
          dryRun,
          checkedMerges: input.checkedMerges,
        }),
      })),
    );

  const dry = await syncAll(true);
  const repos: SyncRepo[] = dry.map(({ t, r }) => ({
    repo: t.settings.repo,
    baseBranch: t.baseBranch,
    baseSha: r.base,
    conflictFiles: r.result === 'conflict' ? r.files : [],
  }));
  const conflicts = dry.filter(
    (x): x is { t: Target; r: Extract<SyncResult, { result: 'conflict' }> } => x.r.result === 'conflict',
  );
  if (conflicts.length) {
    const note = conflicts
      .map(({ t, r }) =>
        describe(t.settings.repo, multi, `conflict with ${t.baseBranch} in ${r.files.join(', ') || 'some files'}`),
      )
      .join('; ');
    log('sync', `task ${task.id}: ${note}`);
    return { result: 'conflict', note: `${note}.`, check: null, repos };
  }
  if (dry.every((x) => x.r.result === 'up_to_date')) {
    const note = dry.some((x) => x.r.result === 'up_to_date' && x.r.checkedMerge)
      ? 'The base branch has no new commits after the last merge. A code run checked the merge.'
      : 'The base branch has no new commits.';
    log('sync', `task ${task.id}: ${note}`);
    return { result: 'up_to_date', note, check: null, repos };
  }

  const done = await syncAll(false);
  const merged = done.filter(
    (x): x is { t: Target; r: Extract<SyncResult, { result: 'merged' }> } => x.r.result === 'merged',
  );
  const merges = merged.map(({ r }) => r.sha);
  const note = multi
    ? `${merged.map(({ t }) => describe(t.settings.repo, true, `merged ${t.baseBranch} with no conflict`)).join('; ')}.`
    : `Merged ${merged[0]?.t.baseBranch ?? 'the base branch'} with no conflict.`;
  log('sync', `task ${task.id}: ${note}`);
  if (!input.check) {
    log('sync', `task ${task.id}: the pipeline has no check. The factory pushes the merge with no check.`);
    return { result: 'merged', note, check: null, repos, merges };
  }
  const check = await runCheckOnly(deps, {
    taskId: task.id,
    step: input.step,
    check: input.check,
    round: input.round,
    prRound: input.prRound,
  });
  return {
    result: 'merged',
    note: check.passed ? `${note} The check passed.` : `${note} The check failed.`,
    check,
    repos,
    merges,
  };
}
