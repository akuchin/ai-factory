import { ApplicationFailure } from '@temporalio/common';
import {
  type ApprovalUser,
  type EpicPlan,
  type EpicStory,
  planProblems,
  shortSha,
  TASK_STATE_INFO,
} from '@ai-factory/shared';
import { agentFor } from '../config';
import { agentTraits } from '../agent/types';
import { branchOf, epicBranchFor } from '../domain/branches';
import type { Task } from '../domain/task';
import { SIMULATED_SHA } from '../agent/simulated';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../github/github';
import { specPathFor } from '../pipeline/load';
import { errorMessage, log } from '../util';
import { type Deps, forTask, repoOf, requireTask, taskSettings, taskUrl } from './deps';
import { answerReviews } from './pull-request';
import { publishStatus } from './status';
import { summarySection } from './story';

export interface EpicStoryRef {
  key: string;
  taskId: number;
  workflowId: string;
}

export const storyWorkflowId = (epicWorkflowId: string, key: string) => `${epicWorkflowId}/${key}`;

/** The simulated agent has no repository. The epic then only records the stories. */
function usesRepository(deps: Deps, task: Task): boolean {
  const agent = deps.agents[agentFor(deps.config, repoOf(deps.config, task.repo))];
  return !!agent && agentTraits(agent).usesRepository;
}

function targets(deps: Deps, task: Task): { settings: RepoSettings; key: string | null }[] {
  const repo = repoOf(deps.config, task.repo);
  return [
    { settings: repo, key: null },
    ...repo.with.map((w) => ({ settings: { repo: w.repo, auth: w.auth, label: repo.label }, key: w.repo })),
  ];
}

/**
 * After the approval of a plan version: the plan file goes to the epic branch, and the stories of the plan get
 * tasks. A story that started keeps its text. A story that did not start and is not in the new version goes away.
 * A repeated call does the same work again with no change.
 */
export async function startEpic(
  allDeps: Deps,
  input: { taskId: number; version: number; user?: ApprovalUser | null },
): Promise<{ plan: EpicPlan; stories: EpicStoryRef[] }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, github } = deps;
  const spec = await store.getSpecVersion(task.id, input.version);
  const plan = spec?.plan ?? null;
  if (!spec || !plan) throw ApplicationFailure.nonRetryable(`Plan v${input.version} has no stories.`);
  const problems = planProblems(plan);
  if (problems.length) throw ApplicationFailure.nonRetryable(`Plan v${input.version}: ${problems.join(' ')}`);

  const branch = epicBranchFor(task.issueNumber);
  const { pipeline } = await store.getTaskExtra(task.id);
  const path = specPathFor(pipeline?.specPath ?? '', task.issueNumber, task.title, 'epic');
  if (!usesRepository(deps, task)) {
    await store.setApprovedSpec(task.id, input.version, path, SIMULATED_SHA, 'person', input.user ?? null);
  } else {
    if (!github.write) {
      throw ApplicationFailure.nonRetryable(
        'An epic needs GitHub writes (github.write: true): the stories start from the epic branch on GitHub.',
      );
    }
    const repo = repoOf(config, task.repo);
    for (const t of targets(deps, task)) {
      const { defaultBranch } = await mirror.fetch(t.settings);
      const remote = await mirror.fetchBranch(t.settings, branch);
      if (remote) await mirror.setBranch(t.settings.repo, branch, remote);
      else await mirror.createBranch(t.settings.repo, branch, originRef(defaultBranch));
      let head = remote ?? (await mirror.tip(t.settings.repo, branch)) ?? '';
      if (t.key === null) {
        head = await mirror.commitFile(repo.repo, {
          branch,
          baseRef: originRef(defaultBranch),
          path,
          content: spec.content.endsWith('\n') ? spec.content : `${spec.content}\n`,
          message: `Add the approved plan v${input.version} of the epic #${task.issueNumber}\n\nEpic page: ${taskUrl(config, task.id)}`,
          author: taskSettings(deps, task).gitAuthor,
        });
        await store.setTaskBranch(task.id, branch, head);
        await store.setApprovedSpec(task.id, input.version, path, head, 'person', input.user ?? null);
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
    if (old.storyKey.startsWith('fix-') || old.storyKey.startsWith('sync-')) continue;
    if (!plan.stories.some((s) => s.key === old.storyKey)) await store.removeStory(old.id);
  }
  log('epic', `task ${task.id}: plan v${input.version} with ${plan.stories.length} stories on ${branch}.`);
  return { plan, stories };
}

/** Before a new wave of stories: the epic branch takes the new commits of the default branch. */
export async function syncEpic(allDeps: Deps, input: { taskId: number }): Promise<{ conflict: string | null }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { mirror, github } = deps;
  if (!github.write || !usesRepository(deps, task)) return { conflict: null };
  const branch = epicBranchFor(task.issueNumber);
  const conflicts: string[] = [];
  for (const t of targets(deps, task)) {
    const { defaultBranch } = await mirror.fetch(t.settings);
    if (!(await mirror.fetchBranch(t.settings, branch))) continue;
    const r = await github.mergeBranch(t.settings, {
      base: branch,
      head: defaultBranch,
      message: `Merge ${defaultBranch} into ${branch}`,
    });
    if (r.result === 'conflict') conflicts.push(`${t.settings.repo}: ${defaultBranch} has a conflict with ${branch}`);
    else if (r.result === 'merged')
      log('epic', `task ${task.id}: merged ${defaultBranch} into ${branch} of ${t.settings.repo}.`);
  }
  return { conflict: conflicts.length ? `${conflicts.join('; ')}.` : null };
}

/**
 * The factory merges the PR of a story into the epic branch. The "with" PRs go first, so the main PR is the last
 * one: a retry after a partial merge only merges the rest.
 */
export async function mergeStory(
  allDeps: Deps,
  input: { taskId: number },
): Promise<{ merged: true; note: string } | { merged: false; conflict: string }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, github } = deps;
  const repo = repoOf(config, task.repo);
  const prs = [
    ...(await store.listTaskRepos(task.id)).flatMap((r) => {
      const w = repo.with.find((x) => x.repo === r.repo);
      return w && r.prNumber !== null
        ? [{ settings: { repo: w.repo, auth: w.auth, label: repo.label }, number: r.prNumber }]
        : [];
    }),
    ...(task.prNumber !== null ? [{ settings: repo as RepoSettings, number: task.prNumber }] : []),
  ];
  if (!github.write || !prs.length) {
    await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
    return { merged: true, note: 'Simulated merge into the epic branch.' };
  }
  for (const pr of prs) {
    const end = await github.pullRequestEnd(pr.settings, pr.number);
    if (end.mergedAt) continue;
    if (!end.open) return { merged: false, conflict: `${pr.settings.repo}#${pr.number} is closed.` };
    const r = await github.mergePullRequest(pr.settings, pr.number, {
      method: (await keepsDefaultBranch(deps, task, pr.settings)) ? 'merge' : 'squash',
      title: `${task.title} (#${pr.number})`,
      message: `Story ${task.storyKey} of the epic #${task.issueNumber}.\n\nTask page: ${taskUrl(config, task.id)}`,
    });
    if (!r.merged) return { merged: false, conflict: `${pr.settings.repo}#${pr.number}: ${r.reason}` };
    log('epic', `task ${task.id}: merged ${pr.settings.repo}#${pr.number} into ${task.baseBranch}.`);
    await deleteQuietly(deps, task, pr.settings, branchOf(task));
  }
  await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
  return { merged: true, note: `The factory merged the PR into ${task.baseBranch}.` };
}

/** A GitHub squash merge loses the default branch that the story merged. See GitMirror.keptParent(). */
async function keepsDefaultBranch(deps: Deps, task: Task, settings: RepoSettings): Promise<boolean> {
  if (!task.baseBranch) return false;
  const { mirror } = deps;
  const { defaultBranch } = await mirror.fetch(settings);
  if (!(await mirror.fetchBranch(settings, task.baseBranch))) return false;
  if (!(await mirror.tip(settings.repo, branchOf(task)))) return false;
  const kept = await mirror.keptParent(settings.repo, {
    baseRef: originRef(task.baseBranch),
    branch: branchOf(task),
    keepRef: originRef(defaultBranch),
  });
  return kept !== null;
}

/**
 * epic.storyPr "on_problem": the story has no PR. The factory merges its branch of the mirror into the epic branch
 * with one squash commit and pushes the epic branch. A push of another story between the read and the push fails the
 * lease, and the next attempt reads the epic branch again.
 */
export async function mergeStoryBranch(
  allDeps: Deps,
  input: { taskId: number },
): Promise<{ merged: true; note: string } | { merged: false; conflict: string }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, github } = deps;
  if (!github.write || !usesRepository(deps, task) || !task.baseBranch) {
    await store.setPrEnd(task.id, { mergedAt: new Date(), closedAt: null });
    return { merged: true, note: 'Simulated merge into the epic branch.' };
  }
  const branch = branchOf(task);
  const withBranches = await store.listTaskRepos(task.id);
  const parts = targets(deps, task).filter((t) => t.key === null || withBranches.some((w) => w.repo === t.key));
  const commits: { t: (typeof parts)[number]; base: string; sha: string }[] = [];
  for (const t of parts) {
    const { defaultBranch } = await mirror.fetch(t.settings);
    const base = await mirror.fetchBranch(t.settings, task.baseBranch);
    if (!base) return { merged: false, conflict: `${t.settings.repo}: the branch ${task.baseBranch} does not exist.` };
    if (!(await mirror.tip(t.settings.repo, branch))) continue;
    const r = await mirror.squashCommit(t.settings.repo, {
      baseRef: originRef(task.baseBranch),
      branch,
      keepRef: originRef(defaultBranch),
      message: `${task.title}\n\nStory ${task.storyKey} of the epic #${task.issueNumber}.\nTask page: ${taskUrl(config, task.id)}`,
      author: taskSettings(deps, task).gitAuthor,
    });
    if ('conflict' in r) return { merged: false, conflict: `${t.settings.repo}: ${r.conflict}` };
    commits.push({ t, base, sha: r.sha });
  }
  for (const c of commits) {
    await mirror.setBranch(c.t.settings.repo, task.baseBranch, c.sha);
    await mirror.push(c.t.settings, task.baseBranch, c.base);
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
    await deps.github.deleteBranch(settings, branch);
  } catch (err) {
    log('github', `task ${task.id}: cannot delete ${branch} of ${settings.repo}: ${errorMessage(err)}`);
  }
}

/** After the merge of the final PR: the epic branch and each story branch that the factory pushed. */
export async function cleanupEpic(allDeps: Deps, input: { taskId: number }): Promise<void> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { store, github } = deps;
  if (!github.write || !usesRepository(deps, task)) return;
  const stories = await store.listStories(task.id);
  for (const t of targets(deps, task)) {
    await deleteQuietly(deps, task, t.settings, epicBranchFor(task.issueNumber));
    for (const s of stories) {
      if (s.prNumber !== null || s.withPrs.some((p) => p.repo === t.settings.repo)) {
        await deleteQuietly(deps, task, t.settings, branchOf(s));
      }
    }
  }
}

export interface EpicPrStory {
  key: string;
  title: string;
  prUrl: string | null;
  /** The squash commit of a story with no PR. */
  commitUrl: string | null;
  taskUrl: string;
  skipped: boolean;
}

export function epicPrBody(p: {
  issueNumber: number;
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
    (s) => `| [\`${s.key}\`](${s.taskUrl}) | ${s.title.replace(/\|/g, '\\|')} | ${where(s)} |`,
  );
  return [
    `Closes #${p.issueNumber}.`,
    `Epic page: ${p.taskUrl}`,
    ...(p.planSummary ? [`## Plan\n\n${p.planSummary}`] : []),
    `## Stories\n\nEach story had its own spec, review, and QA. Review this PR story by story: each story is one commit.\n\n| Story | Title | Change |\n| --- | --- | --- |\n${rows.join('\n')}`,
    '---\nOpened by AI Factory.',
  ].join('\n\n');
}

/** The PR from the epic branch to the default branch, in each repository with new commits. */
export async function openEpicPr(
  allDeps: Deps,
  input: { taskId: number; prRound: number },
): Promise<{ note: string; ended?: 'merged' | 'closed' }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, mirror, github } = deps;
  const branch = epicBranchFor(task.issueNumber);
  const stories: EpicPrStory[] = (await store.listStories(task.id)).map((s) => ({
    key: s.storyKey,
    title: s.title,
    prUrl: s.prUrl,
    commitUrl: s.mergedSha ? `https://github.com/${task.repo}/commit/${s.mergedSha}` : null,
    taskUrl: taskUrl(config, s.id),
    skipped: s.storySkipped,
  }));
  if (!github.write || !usesRepository(deps, task)) {
    const note = `Simulated final PR of the epic (${github.write ? 'no repository' : 'GitHub writes are off'}).`;
    await publishStatus(deps, task.id, 'pr_ready');
    return { note };
  }
  const repo = repoOf(config, task.repo);
  if (input.prRound > 0 && task.prNumber !== null) {
    const end = await github.pullRequestEnd(repo, task.prNumber);
    if (!end.open) {
      await store.setPrEnd(task.id, end);
      const ended = end.mergedAt ? 'merged' : 'closed';
      return { note: `The final PR #${task.prNumber} was ${ended} during PR round ${input.prRound}.`, ended };
    }
  }
  const { approvedSpec } = await store.getTaskExtra(task.id);
  const plan = approvedSpec ? await store.getSpecVersion(task.id, approvedSpec.version) : null;
  const body = epicPrBody({
    issueNumber: task.issueNumber,
    taskUrl: taskUrl(config, task.id),
    planSummary: plan ? summarySection(plan.content) : null,
    stories,
  });
  const opened: string[] = [];
  let main: { number: number; url: string; created: boolean } | null = null;
  for (const t of targets(deps, task)) {
    const { defaultBranch } = await mirror.fetch(t.settings);
    const head = await mirror.fetchBranch(t.settings, branch);
    if (!head) continue;
    await mirror.setBranch(t.settings.repo, branch, head);
    const commits = await mirror.log(t.settings.repo, originRef(defaultBranch), branch);
    if (!commits.length) continue;
    const pr = await github.upsertPullRequest(t.settings, {
      head: branch,
      base: defaultBranch,
      title: `Epic: ${task.title}`,
      draft: false,
      body:
        t.key === null
          ? body
          : `Part of ${task.repo}#${task.issueNumber}. The PR of the main repository closes the issue.\n\n${body}`,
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
    await github.setStatusLabel(repo, task.issueNumber, TASK_STATE_INFO.pr_ready.label);
    await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
    if (main.created) {
      await github.comment(
        repo,
        task.issueNumber,
        `AI Factory: all stories of the epic are merged into \`${branch}\`. The final PR: ${main.url}\n\nEpic page: ${taskUrl(config, task.id)}`,
      );
    }
  } catch (err) {
    log('github', `task ${task.id}: cannot publish the final PR: ${errorMessage(err)}`);
  }
  if (input.prRound > 0) {
    const fix = stories.find((s) => s.key === fixKey(input.prRound));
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

export const fixKey = (prRound: number) => `fix-${prRound}`;

/** A "Request changes" review of the final PR: one story that fixes all remarks on the epic branch. */
export async function createFixStory(
  deps: Deps,
  input: { taskId: number; prRound: number; conflict?: string | null },
): Promise<EpicStoryRef> {
  const { store, mirror } = deps;
  const task = await requireTask(store, input.taskId);
  const merge = input.conflict
    ? `First merge the default branch: ${mergeDefaultText((await mirror.fetch(repoOf(deps.config, task.repo))).defaultBranch)} ` +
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
  const story: EpicStory = {
    key: fixKey(input.prRound),
    title: `Fix the review of the final PR, round ${input.prRound}`,
    body:
      'A reviewer selected "Request changes" on the final PR of the epic. Change the code for each remark below. ' +
      'Keep the behavior of the merged stories that the remarks do not touch.\n\n' +
      merge +
      (remarks.join('\n') || '- The review has no text. Read the review on GitHub.'),
    acceptance: ['Each remark of the review is fixed, or the PR description tells why not.'],
    dependsOn: [],
    areas: [],
  };
  const [ref] = await store.upsertStories(task.id, [story], {
    baseBranch: epicBranchFor(task.issueNumber),
    workflowId: (key) => storyWorkflowId(task.workflowId, key),
  });
  if (!ref) throw new Error('The fix story was not created.');
  return ref;
}

const mergeDefaultText = (defaultBranch: string) =>
  `Merge origin/${defaultBranch} into the task branch with "git merge origin/${defaultBranch}" and resolve each ` +
  'conflict. Keep the behavior of the merged stories of the epic and the new behavior of the default branch.';

/** "Resolve by an agent" of a sync conflict: one story that merges the default branch into the epic branch. */
export async function createSyncStory(deps: Deps, input: { taskId: number; n: number }): Promise<EpicStoryRef> {
  const { store, mirror } = deps;
  const task = await requireTask(store, input.taskId);
  const { defaultBranch } = await mirror.fetch(repoOf(deps.config, task.repo));
  const story: EpicStory = {
    key: `sync-${input.n}`,
    title: `Merge ${defaultBranch} into the epic branch`,
    body:
      `The default branch ${defaultBranch} has a merge conflict with the epic branch. ${mergeDefaultText(defaultBranch)} ` +
      'Make no other change. The spec is only this merge.',
    acceptance: [`The task branch contains origin/${defaultBranch}.`, 'The check of the project passes.'],
    dependsOn: [],
    areas: [],
  };
  const [ref] = await store.upsertStories(task.id, [story], {
    baseBranch: epicBranchFor(task.issueNumber),
    workflowId: (key) => storyWorkflowId(task.workflowId, key),
  });
  if (!ref) throw new Error('The sync story was not created.');
  return ref;
}

export async function skipStory(deps: Deps, input: { taskId: number; skipped: boolean }): Promise<void> {
  await deps.store.setStorySkipped(input.taskId, input.skipped);
}
