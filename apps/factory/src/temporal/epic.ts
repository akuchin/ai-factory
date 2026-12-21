import { ApplicationFailure } from '@temporalio/common';
import { withPrefix } from '../domain/commit-message';
import {
  type ApprovalUser,
  issueLabel,
  type SpecApprovalKind,
  type EpicPlan,
  type Finding,
  type PipelineCheck,
  type ResolvedStep,
  planProblems,
  shortSha,
  TASK_STATE_INFO,
} from '@ai-factory/shared';
import { agentFor } from '../config';
import { agentTraits } from '../agent/types';
import { closesLine, type PrIssue } from '../github/pr';
import { branchOf, epicBranchFor } from '../domain/branches';
import { prTitle, type Task } from '../domain/task';
import { SIMULATED_SHA } from '../domain/simulation';
import { ciFixStory, fixStory, fixStoryKey, isFollowUpStory, mergeDefaultText, syncStory } from '../domain/story';
import type { GitMirror } from '../git/git-mirror';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../github/github';
import { errorMessage, log } from '../util';
import {
  type Deps,
  commitsSpec,
  forTask,
  leadIsMain,
  leadRepoOf,
  leadSettings,
  repoOf,
  requireTask,
  taskSettings,
  taskSpecPath,
  targetBranchOf,
  taskUrl,
} from './deps';
import { answerReviews } from './pull-request';
import { publishStatus } from './status';
import { summarySection } from './story';
import { type SyncRepo, type SyncTarget, syncWithBase } from './sync';

interface EpicStoryRef {
  key: string;
  taskId: number;
  workflowId: string;
}

export const storyWorkflowId = (epicWorkflowId: string, key: string) => `${epicWorkflowId}/${key}`;

function usesRepository(deps: Deps, task: Task): boolean {
  const agent = deps.agents[agentFor(deps.config, repoOf(deps.config, task.repo))];
  return !!agent && agentTraits(agent).usesRepository;
}

function targets(deps: Deps, task: Task): { settings: RepoSettings; key: string | null }[] {
  const repo = repoOf(deps.config, task.repo);
  return [
    { settings: repo, key: null },
    ...repo.with.map((w) => ({
      settings: { repo: w.repo, auth: w.auth, label: repo.label, authors: repo.authors, branch: w.branch },
      key: w.repo,
    })),
  ];
}

async function epicBaseOf(
  mirror: GitMirror,
  settings: RepoSettings,
  task: Pick<Task, 'repo' | 'targetBranch'>,
): Promise<{ branch: string; sha: string }> {
  const { defaultBranch, baseSha } = await mirror.fetch(settings);
  const wanted = targetBranchOf(settings, task);
  if (!wanted) return { branch: defaultBranch, sha: baseSha };
  const sha = await mirror.fetchBranch(settings, wanted);
  if (!sha) throw ApplicationFailure.nonRetryable(`The branch ${wanted} of ${settings.repo} does not exist.`);
  return { branch: wanted, sha };
}

async function keptBranchOf(mirror: GitMirror, settings: RepoSettings, task: Pick<Task, 'repo' | 'targetBranch'>) {
  return targetBranchOf(settings, task) ?? (await mirror.fetch(settings)).defaultBranch;
}

export async function startEpic(
  allDeps: Deps,
  input: { taskId: number; version: number; user?: ApprovalUser | null; by?: SpecApprovalKind },
): Promise<{ plan: EpicPlan; stories: EpicStoryRef[] }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, codeHost } = deps;
  const spec = await store.getSpecVersion(task.id, input.version);
  const plan = spec?.plan ?? null;
  if (!spec || !plan) throw ApplicationFailure.nonRetryable(`Plan v${input.version} has no stories.`);
  const problems = planProblems(plan, config.epicPlan.maxStories);
  if (problems.length) throw ApplicationFailure.nonRetryable(`Plan v${input.version}: ${problems.join(' ')}`);

  const branch = epicBranchFor(task);
  const { pipeline } = await store.getTaskExtra(task.id);
  const path = taskSpecPath(config, task, pipeline, 'epic');
  if (!usesRepository(deps, task)) {
    await store.setApprovedSpec(task.id, input.version, path, SIMULATED_SHA, input.by ?? 'person', input.user ?? null);
  } else {
    if (!codeHost.write) {
      throw ApplicationFailure.nonRetryable(
        'An epic needs GitHub writes (github.write: true): the stories start from the epic branch on GitHub.',
      );
    }
    const repo = repoOf(config, task.repo);
    for (const t of targets(deps, task)) {
      const { branch: defaultBranch } = await epicBaseOf(mirror, t.settings, task);
      const remote = await mirror.fetchBranch(t.settings, branch);
      if (remote) await mirror.setBranch(t.settings.repo, branch, remote);
      else await mirror.createBranch(t.settings.repo, branch, originRef(defaultBranch));
      let head = remote ?? (await mirror.tip(t.settings.repo, branch)) ?? '';
      if (t.key === null) {
        if (commitsSpec(task, pipeline))
          head = await mirror.commitFile(repo.repo, {
            branch,
            baseRef: originRef(defaultBranch),
            path,
            content: spec.content.endsWith('\n') ? spec.content : `${spec.content}\n`,
            message: withPrefix(
              `Add the approved plan v${input.version} of the epic ${issueLabel(task, false)}\n\nEpic page: ${taskUrl(config, task.id)}`,
              task.commitMessage,
            ),
            author: taskSettings(deps, task).gitAuthor,
          });
        await store.setTaskBranch(task.id, branch, head);
        await store.setApprovedSpec(task.id, input.version, path, head, input.by ?? 'person', input.user ?? null);
      } else {
        await store.setTaskRepoBranch(task.id, t.key, branch, head);
      }
      if (head !== remote) {
        const sha = await mirror.push(t.settings, branch, remote ?? '');
        await store.setPushedSha(task.id, t.key, sha);
      }
      log('epic', `task ${task.id}: ${branch} of ${t.settings.repo} is at ${shortSha(head)}.`);
    }
  }
  await store.setBaseBranch(task.id, branch);
  const stories = await store.upsertStories(task.id, plan.stories, {
    baseBranch: branch,
    workflowId: (key) => storyWorkflowId(task.workflowId, key),
  });
  for (const old of await store.listStories(task.id)) {
    if (isFollowUpStory(old.storyKey)) continue;
    if (!plan.stories.some((s) => s.key === old.storyKey)) await store.removeStory(old.id);
  }
  log('epic', `task ${task.id}: plan v${input.version} with ${plan.stories.length} stories on ${branch}.`);
  return { plan, stories };
}

export interface EpicSyncResult {
  result: 'up_to_date' | 'merged' | 'conflict' | 'check_failed';
  note: string;
  repos: SyncRepo[];
  findings: Finding[];
}

interface EpicSyncInput {
  taskId: number;
  step: ResolvedStep;
  check: PipelineCheck | null;
  round: number;
  prRound: number;
}

export async function syncEpic(allDeps: Deps, input: EpicSyncInput): Promise<EpicSyncResult> {
  return syncEpicBranch(allDeps, input);
}

async function syncEpicBranch(allDeps: Deps, input: EpicSyncInput): Promise<EpicSyncResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { mirror, store, codeHost } = deps;
  const upToDate = (note: string): EpicSyncResult => ({
    result: 'up_to_date',
    note,
    repos: [],
    findings: [],
  });
  if (!codeHost.write || !usesRepository(deps, task)) return upToDate('No sync of the epic branch: no push.');
  const branch = epicBranchFor(task);
  const remotes: Record<string, string> = {};
  const syncTargets: SyncTarget[] = [];
  for (const t of targets(deps, task)) {
    const base = await epicBaseOf(mirror, t.settings, task);
    const remote = await mirror.fetchBranch(t.settings, branch);
    if (!remote) continue;
    await mirror.setBranch(t.settings.repo, branch, remote);
    remotes[t.settings.repo] = remote;
    syncTargets.push({
      settings: { repo: t.settings.repo, auth: t.settings.auth },
      key: t.key,
      base: { baseBranch: base.branch, baseSha: base.sha, defaultBranch: base.branch },
    });
  }
  if (!syncTargets.length) return upToDate(`The epic branch ${branch} does not exist.`);

  const synced = await syncWithBase(deps, task, {
    step: input.step,
    check: input.check,
    round: input.round,
    prRound: input.prRound,
    checkedTips: remotes,
    branch,
    targets: syncTargets,
    takeRemote: false,
  });
  if (synced.result === 'conflict')
    return {
      result: 'conflict',
      note: synced.note,
      repos: synced.repos,
      findings: [],
    };
  if (synced.check && !synced.check.passed) {
    const findings = synced.check.findings.filter((f) => f.severity === 'blocking');
    return {
      result: 'check_failed',
      note: synced.note,
      repos: synced.repos,
      findings,
    };
  }
  for (const t of syncTargets) {
    const tip = synced.tips[t.settings.repo];
    const remote = remotes[t.settings.repo];
    if (!tip || tip === remote) continue;
    const sha = await mirror.push(t.settings, branch, remote);
    await store.setPushedSha(task.id, t.key, sha);
    log('epic', `task ${task.id}: pushed ${branch} of ${t.settings.repo} as ${shortSha(sha)}.`);
  }
  return {
    result: synced.result,
    note: synced.note,
    repos: synced.repos,
    findings: [],
  };
}

export type MergeStoryResult =
  | { merged: true; note: string }
  | { merged: false; conflict: string }
  | { merged: false; moved: true };

async function epicMoved(deps: Deps, task: Task, parts: { settings: RepoSettings }[]): Promise<boolean> {
  const { mirror } = deps;
  if (!task.baseBranch) return false;
  for (const p of parts) {
    const base = await mirror.fetchBranch(p.settings, task.baseBranch);
    if (!base || !(await mirror.tip(p.settings.repo, branchOf(task)))) continue;
    if (!(await mirror.contains(p.settings.repo, originRef(task.baseBranch), branchOf(task)))) return true;
  }
  return false;
}

export async function mergeStory(allDeps: Deps, input: { taskId: number }): Promise<MergeStoryResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost } = deps;
  const repo = repoOf(config, task.repo);
  const prs = [
    ...(await store.listTaskRepos(task.id)).flatMap((r) => {
      const w = repo.with.find((x) => x.repo === r.repo);
      return w && r.prNumber !== null ? [{ settings: leadSettings(repo, w.repo), number: r.prNumber }] : [];
    }),
    ...(task.prNumber !== null && leadIsMain(task) ? [{ settings: repo as RepoSettings, number: task.prNumber }] : []),
  ];
  if (!codeHost.write || !prs.length) {
    await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
    return { merged: true, note: 'Simulated merge into the epic branch.' };
  }
  const ends = new Map<string, Awaited<ReturnType<typeof codeHost.pullRequestEnd>>>();
  for (const pr of prs) {
    const end = await codeHost.pullRequestEnd(pr.settings, pr.number);
    if (!end.mergedAt && !end.open)
      return {
        merged: false,
        conflict: `${pr.settings.repo}#${pr.number} is closed.`,
      };
    ends.set(pr.settings.repo, end);
  }
  if (
    await epicMoved(
      deps,
      task,
      prs.filter((pr) => !ends.get(pr.settings.repo)?.mergedAt).map((pr) => ({ settings: pr.settings })),
    )
  ) {
    return { merged: false, moved: true };
  }
  for (const pr of prs) {
    if (ends.get(pr.settings.repo)?.mergedAt) continue;
    const r = await codeHost.mergePullRequest(pr.settings, pr.number, {
      method: (await keepsTargetBranch(deps, task, pr.settings)) ? 'merge' : 'squash',
      title: withPrefix(`${task.title} (#${pr.number})`, task.commitMessage),
      message: `Story ${task.storyKey} of the epic ${issueLabel(task, false)}.\n\nTask page: ${taskUrl(config, task.id)}`,
    });
    if (!r.merged) return { merged: false, conflict: `${pr.settings.repo}#${pr.number}: ${r.reason}` };
    log('epic', `task ${task.id}: merged ${pr.settings.repo}#${pr.number} into ${task.baseBranch}.`);
    await deleteQuietly(deps, task, pr.settings, branchOf(task));
  }
  await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
  return { merged: true, note: `The factory merged the PR into ${task.baseBranch}.` };
}

async function keepsTargetBranch(deps: Deps, task: Task, settings: RepoSettings): Promise<boolean> {
  if (!task.baseBranch) return false;
  const { mirror } = deps;
  const keepBranch = await keptBranchOf(mirror, settings, task);
  if (!(await mirror.fetchBranch(settings, task.baseBranch))) return false;
  if (!(await mirror.tip(settings.repo, branchOf(task)))) return false;
  const kept = await mirror.keptParent(settings.repo, {
    baseRef: originRef(task.baseBranch),
    branch: branchOf(task),
    keepRef: originRef(keepBranch),
  });
  return kept !== null;
}

export async function mergeStoryBranch(allDeps: Deps, input: { taskId: number }): Promise<MergeStoryResult> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, codeHost } = deps;
  if (!codeHost.write || !usesRepository(deps, task) || !task.baseBranch) {
    await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
    return { merged: true, note: 'Simulated merge into the epic branch.' };
  }
  const branch = branchOf(task);
  const withBranches = await store.listTaskRepos(task.id);
  const parts = targets(deps, task).filter((t) => t.key === null || withBranches.some((w) => w.repo === t.key));
  if (await epicMoved(deps, task, parts)) return { merged: false, moved: true };
  const commits: { t: (typeof parts)[number]; base: string; sha: string }[] = [];
  for (const t of parts) {
    const keepBranch = await keptBranchOf(mirror, t.settings, task);
    const base = await mirror.fetchBranch(t.settings, task.baseBranch);
    if (!base) return { merged: false, conflict: `${t.settings.repo}: the branch ${task.baseBranch} does not exist.` };
    if (!(await mirror.tip(t.settings.repo, branch))) continue;
    const r = await mirror.squashCommit(t.settings.repo, {
      baseRef: originRef(task.baseBranch),
      branch,
      keepRef: originRef(keepBranch),
      message: withPrefix(
        `${task.title}\n\nStory ${task.storyKey} of the epic ${issueLabel(task, false)}.\nTask page: ${taskUrl(config, task.id)}`,
        task.commitMessage,
      ),
      author: taskSettings(deps, task).gitAuthor,
    });
    if ('conflict' in r) return { merged: false, conflict: `${t.settings.repo}: ${r.conflict}` };
    commits.push({ t, base, sha: r.sha });
  }
  for (const c of commits) {
    await mirror.pushCommit(c.t.settings, task.baseBranch, c.sha, c.base);
    log(
      'epic',
      `task ${task.id}: merged ${branch} into ${task.baseBranch} of ${c.t.settings.repo} as ${shortSha(c.sha)}.`,
    );
  }
  const main = commits.find((c) => c.t.key === null);
  if (main) await store.setMergedSha(task.id, main.sha);
  await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
  return { merged: true, note: `The factory merged the story into ${task.baseBranch} with no PR.` };
}

async function deleteQuietly(deps: Deps, task: Task, settings: RepoSettings, branch: string): Promise<void> {
  try {
    await deps.codeHost.deleteBranch(settings, branch, task.branchPrefix);
  } catch (err) {
    log('github', `task ${task.id}: cannot delete ${branch} of ${settings.repo}: ${errorMessage(err)}`);
  }
}

export async function cleanupEpic(allDeps: Deps, input: { taskId: number }): Promise<void> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { store, codeHost } = deps;
  if (!codeHost.write || !usesRepository(deps, task)) return;
  const stories = await store.listStories(task.id);
  for (const t of targets(deps, task)) {
    await deleteQuietly(deps, task, t.settings, epicBranchFor(task));
    for (const s of stories) {
      if (s.prNumber !== null || s.withPrs.some((p) => p.repo === t.settings.repo)) {
        await deleteQuietly(deps, task, t.settings, branchOf(s));
      }
    }
  }
}

interface EpicPrStory {
  key: string;
  title: string;
  prUrl: string | null;
  commitUrl: string | null;
  taskUrl: string;
  skipped: boolean;
}

export function epicPrBody(p: {
  issue: PrIssue;
  taskUrl: string;
  planSummary: string | null;
  stories: EpicPrStory[];
}): string {
  const where = (s: EpicPrStory) => {
    if (s.skipped) return 'skipped';
    if (s.prUrl) return s.prUrl;
    return s.commitUrl ? `[commit](${s.commitUrl})` : 'not merged';
  };
  const rows = p.stories.map(
    (s) => `| [\`${s.key}\`](${s.taskUrl}) | ${s.title.replace(/[\\|]/g, '\\$&')} | ${where(s)} |`,
  );
  return [
    closesLine(p.issue),
    `Epic page: ${p.taskUrl}`,
    ...(p.planSummary ? [`## Plan\n\n${p.planSummary}`] : []),
    `## Stories\n\nEach story had its own spec, review, and QA. Review this PR story by story: each story is one commit.\n\n| Story | Title | Change |\n| --- | --- | --- |\n${rows.join('\n')}`,
    '---\nOpened by AI Factory.',
  ].join('\n\n');
}

export async function openEpicPr(
  allDeps: Deps,
  input: { taskId: number; prRound: number },
): Promise<{ note: string; ended?: 'merged' | 'closed' }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, codeHost } = deps;
  const branch = epicBranchFor(task);
  const stories: EpicPrStory[] = (await store.listStories(task.id)).map((s) => ({
    key: s.storyKey,
    title: s.title,
    prUrl: s.prUrl,
    commitUrl: s.mergedSha ? `https://github.com/${task.repo}/commit/${s.mergedSha}` : null,
    taskUrl: taskUrl(config, s.id),
    skipped: s.storySkipped,
  }));
  if (!codeHost.write || !usesRepository(deps, task)) {
    const note = `Simulated final PR of the epic (${codeHost.write ? 'no repository' : 'GitHub writes are off'}).`;
    await publishStatus(deps, task.id, 'pr_ready');
    return { note };
  }
  const repo = repoOf(config, task.repo);
  if (input.prRound > 0 && task.prNumber !== null) {
    const end = await codeHost.pullRequestEnd(leadRepoOf(config, task), task.prNumber);
    if (!end.open) {
      await store.setPrEnd(task.id, end);
      const ended = end.mergedAt ? 'merged' : 'closed';
      return { note: `The final PR #${task.prNumber} was ${ended} during PR round ${input.prRound}.`, ended };
    }
  }
  const { approvedSpec } = await store.getTaskExtra(task.id);
  const plan = approvedSpec ? await store.getSpecVersion(task.id, approvedSpec.version) : null;
  const body = epicPrBody({
    issue: task,
    taskUrl: taskUrl(config, task.id),
    planSummary: plan ? summarySection(plan.content) : null,
    stories,
  });
  const opened: string[] = [];
  let main: { number: number; url: string; created: boolean } | null = null;
  for (const t of targets(deps, task)) {
    const { branch: targetBranch } = await epicBaseOf(mirror, t.settings, task);
    const head = await mirror.fetchBranch(t.settings, branch);
    if (!head) continue;
    await mirror.setBranch(t.settings.repo, branch, head);
    const commits = await mirror.log(t.settings.repo, originRef(targetBranch), branch);
    if (!commits.length) continue;
    const pr = await codeHost.upsertPullRequest(t.settings, {
      head: branch,
      base: targetBranch,
      title: prTitle({ ...task, title: `Epic: ${task.title}` }),
      draft: false,
      body:
        t.key === null
          ? body
          : `Part of ${issueLabel(task)}. The PR of the main repository closes the issue.\n\n${body}`,
    });
    if (t.key === null) main = pr;
    else await store.setTaskRepoPr(task.id, t.key, pr.number, pr.url);
    opened.push(`${t.settings.repo}#${pr.number}`);
  }
  if (!main) {
    await publishStatus(deps, task.id, 'pr_ready');
    return { note: 'No final PR: the epic branch has no new commits.' };
  }
  await store.setTaskPr(task.id, main.number, main.url);
  try {
    await deps.tracker.setStatus(repo, task.issueKey, 'pr-ready');
    await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
    if (main.created) {
      await deps.tracker.comment(
        repo,
        task.issueKey,
        `AI Factory: all stories of the epic are merged into \`${branch}\`. The final PR: ${main.url}\n\nEpic page: ${taskUrl(config, task.id)}`,
      );
    }
  } catch (err) {
    log('github', `task ${task.id}: cannot publish the final PR: ${errorMessage(err)}`);
  }
  if (input.prRound > 0) {
    const fix = stories.find((s) => s.key === fixStoryKey(input.prRound));
    await answerReviews(deps, task, main.number, {
      prRound: input.prRound,
      draft: false,
      summaries: fix
        ? [`The fix story \`${fix.key}\` is merged into ${branch}: ${fix.prUrl ?? fix.commitUrl ?? fix.taskUrl}`]
        : [],
    });
  }
  return { note: `Final PR ${opened.join(', ')}.` };
}

export async function createFixStory(
  deps: Deps,
  input: { taskId: number; prRound: number; conflict?: string | null; ci?: boolean },
): Promise<EpicStoryRef> {
  const { store, mirror } = deps;
  const task = await requireTask(store, input.taskId);
  const merge = input.conflict
    ? `First merge the target branch: ${mergeDefaultText((await epicBaseOf(mirror, repoOf(deps.config, task.repo), task)).branch)} ` +
      `(${input.conflict})\n\n`
    : '';
  const review = await store.prReviewInput(task.id, input.prRound);
  const remarks = [
    ...review.reviews.filter((r) => r.body.trim()).map((r) => `- Review of ${r.author}: ${r.body.trim()}`),
    ...review.comments.map(
      (c) =>
        `- ${c.path ?? 'the PR'}${c.line ? `:${c.line}` : ''} (${c.author}): ${c.body.replace(/\s+/g, ' ').trim()}`,
    ),
  ];
  const ciFailures = await store.prRoundCiFailures(task.id, input.prRound);
  const story =
    input.ci && ciFailures !== null
      ? ciFixStory(input.prRound, ciFailures, merge)
      : fixStory(input.prRound, remarks, merge, ciFailures);
  const [ref] = await store.upsertStories(task.id, [story], {
    baseBranch: epicBranchFor(task),
    workflowId: (key) => storyWorkflowId(task.workflowId, key),
  });
  if (!ref) throw new Error('The fix story was not created.');
  return ref;
}

export async function createSyncStory(
  deps: Deps,
  input: { taskId: number; n: number; problem?: EpicSyncResult | null },
): Promise<EpicStoryRef> {
  const { store, mirror } = deps;
  const task = await requireTask(store, input.taskId);
  const { branch: targetBranch } = await epicBaseOf(mirror, repoOf(deps.config, task.repo), task);
  const story = syncStory(input.n, targetBranch, syncProblemLines(input.problem ?? null));
  const [ref] = await store.upsertStories(task.id, [story], {
    baseBranch: epicBranchFor(task),
    workflowId: (key) => storyWorkflowId(task.workflowId, key),
  });
  if (!ref) throw new Error('The sync story was not created.');
  return ref;
}

function syncProblemLines(problem: EpicSyncResult | null): string {
  if (!problem) return '';
  if (problem.result === 'conflict') return problem.note;
  return [problem.note, ...problem.findings.map((f) => `- ${f.title}${f.detail ? `: ${f.detail}` : ''}`)].join('\n');
}

export async function skipStory(deps: Deps, input: { taskId: number; skipped: boolean }): Promise<void> {
  await deps.store.setStorySkipped(input.taskId, input.skipped);
}
