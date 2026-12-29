import { withPrefix } from '../domain/commit-message';
import type { Finding, PipelineCheck, ResolvedStep } from '@ai-factory/shared';
import { originRef } from '../git/mirror';
import type { MirrorRepo, RemoteMerges, SyncPlan } from '../git/git-mirror';
import { log } from '../util';
import { runCheckOnly } from './check-step';
import type { Task } from '../domain/task';
import { type BaseInfo, baseOf, type Deps, forTask, repoOf, requireTask, taskSettings } from './deps';

interface SyncTaskInput {
  taskId: number;
  step: ResolvedStep;
  check: PipelineCheck | null;
  round: number;
  prRound: number;
  checkedTips: Record<string, string>;
}

export interface SyncTaskResult {
  result: 'up_to_date' | 'merged' | 'conflict';
  note: string;
  check: { passed: boolean; findings: Finding[] } | null;
  repos: SyncRepo[];
  tips: Record<string, string>;
}

export interface SyncRepo {
  repo: string;
  baseBranch: string;
  baseSha: string;
  conflictFiles: string[];
}

const describe = (repo: string, multi: boolean, text: string) => (multi ? `${repo}: ${text}` : text);

export async function syncTaskBranch(allDeps: Deps, input: SyncTaskInput): Promise<SyncTaskResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost, mirror } = deps;
  const withBranches = await store.prs.listTaskRepos(task.id);
  const branch = task.branch ?? withBranches[0]?.branch ?? null;
  if (!codeHost.write || !branch) {
    return { result: 'up_to_date', note: 'No sync with the base branch: no push.', check: null, repos: [], tips: {} };
  }

  const repo = repoOf(config, task.repo);
  const settings: MirrorRepo[] = [
    ...(task.branch ? [repo] : []),
    ...repo.with.filter((w) => withBranches.some((x) => x.repo === w.repo)),
  ];
  const targets: SyncTarget[] = [];
  for (const s of settings) {
    const base = await baseOf(mirror, s, task);
    targets.push({ settings: { repo: s.repo, auth: s.auth }, key: s.repo === task.repo ? null : s.repo, base });
  }
  return syncWithBase(deps, task, { ...input, branch, targets, takeRemote: true });
}

export interface SyncTarget {
  settings: MirrorRepo;
  key: string | null;
  base: BaseInfo;
}

export async function takeRemote(
  deps: Deps,
  task: Task,
  t: SyncTarget,
  branch: string,
  baseRef = originRef(t.base.baseBranch),
): Promise<RemoteMerges> {
  const pushed = await deps.store.prs.pushedSha(task.id, t.key);
  if (pushed) await deps.mirror.fetchCommits(t.settings, [pushed]);
  return deps.mirror.takeRemoteMerges(t.settings, {
    branch,
    remoteRef: originRef(branch),
    pushed,
    baseRef,
    message: withPrefix(`Merge ${branch} into ${branch}`, task.commitMessage),
    author: taskSettings(deps, task).gitAuthor,
  });
}

interface SyncCore {
  step: ResolvedStep;
  check: PipelineCheck | null;
  round: number;
  prRound: number;
  checkedTips: Record<string, string>;
  branch: string;
  targets: SyncTarget[];
  takeRemote: boolean;
}

export async function syncWithBase(deps: Deps, task: Task, input: SyncCore): Promise<SyncTaskResult> {
  const { mirror } = deps;
  const { branch, targets } = input;
  const multi = targets.length > 1;
  const author = taskSettings(deps, task).gitAuthor;
  const baseRef = (t: SyncTarget) => originRef(t.base.baseBranch);
  const mergeMessage = (t: SyncTarget) => withPrefix(`Merge ${t.base.baseBranch} into ${branch}`, task.commitMessage);

  const took: string[] = [];
  const takeConflicts = new Map<SyncTarget, string[]>();
  for (const t of input.takeRemote ? targets : []) {
    await mirror.fetchBranch(t.settings, branch);
    const taken = await takeRemote(deps, task, t, branch);
    if (taken.result === 'moved' || taken.result === 'merged') took.push(t.base.baseBranch);
    if (taken.result === 'conflict') takeConflicts.set(t, taken.files);
  }

  const plans = await Promise.all(
    targets.map(async (t) => ({
      t,
      r: await mirror.planSync(t.settings, {
        baseRef: baseRef(t),
        branch,
        message: mergeMessage(t),
        author,
        checkedTip: input.checkedTips[t.settings.repo],
      }),
    })),
  );
  const filesOf = (t: SyncTarget, r: SyncPlan) => takeConflicts.get(t) ?? (r.result === 'conflict' ? r.files : null);
  const repos: SyncRepo[] = plans.map(({ t, r }) => ({
    repo: t.settings.repo,
    baseBranch: t.base.baseBranch,
    baseSha: r.base,
    conflictFiles: filesOf(t, r) ?? [],
  }));
  const tips = Object.fromEntries(plans.map(({ t, r }) => [t.settings.repo, r.tip]));
  const conflicts = plans.flatMap(({ t, r }) => {
    const files = filesOf(t, r);
    return files ? [{ t, files }] : [];
  });
  if (conflicts.length) {
    const note = conflicts
      .map(({ t, files }) =>
        describe(t.settings.repo, multi, `conflict with ${t.base.baseBranch} in ${files.join(', ') || 'some files'}`),
      )
      .join('; ');
    log('sync', `task ${task.id}: ${note}`);
    return { result: 'conflict', note: `${note}.`, check: null, repos, tips };
  }

  const merged = plans.flatMap(({ t, r }) => (r.result === 'merged' ? [{ t, r }] : []));
  for (const { t, r } of merged) {
    await mirror.moveBranch(t.settings, branch, r.sha, r.tip);
    tips[t.settings.repo] = r.sha;
  }
  const unchecked = plans.some(({ r }) => r.result === 'unchecked');
  const takenNote = took.length ? ` Took the merge of ${took.join(', ')} from GitHub.` : '';
  const result = merged.length ? 'merged' : 'up_to_date';
  const mergedNote = merged.map(({ t }) =>
    describe(t.settings.repo, multi, `merged ${t.base.baseBranch} with no conflict`),
  );
  const mergedText = multi ? mergedNote.join('; ') : `Merged ${merged[0]?.t.base.baseBranch} with no conflict`;
  const baseNote = merged.length ? `${mergedText}.` : 'The base branch has no new commits.';
  const note = `${baseNote}${takenNote}`;
  log('sync', `task ${task.id}: ${note}`);
  if (!merged.length && !unchecked) return { result, note, check: null, repos, tips };
  if (!input.check) {
    if (merged.length)
      log('sync', `task ${task.id}: the pipeline has no check. The factory pushes the merge with no check.`);
    return { result, note, check: null, repos, tips };
  }
  const bases = Object.fromEntries(targets.map((t) => [t.settings.repo, t.base]));
  const { check } = await runCheckOnly(deps, {
    taskId: task.id,
    step: input.step,
    check: input.check,
    round: input.round,
    prRound: input.prRound,
    bases,
    branch,
    kind: 'sync',
  });
  const lead = merged.length ? note : `${note} The tip has no passed check.`;
  return {
    result,
    note: check.passed ? `${lead} The check passed.` : `${lead} The check failed.`,
    check,
    repos,
    tips,
  };
}
