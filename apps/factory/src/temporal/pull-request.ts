import { type Finding, shortSha, TASK_STATE_INFO, TRIAGE_KINDS, type TriageKind } from '@ai-factory/shared';
import { SYNC_STEP } from '../agent/types';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../github/github';
import { prBody, prEvidence, prRoundComment, specAnswers } from '../github/pr';
import { errorMessage, log } from '../util';
import type { Task } from '../domain/task';
import { baseOf, commitsSpec, type Deps, forTask, repoOf, requireTask, taskUrl } from './deps';
import { UNKNOWN_AUTHOR } from './pr-review';
import { publishStatus } from './status';
import type { SyncRepo } from './sync';

async function approvedSpecLink(deps: Deps, task: Task) {
  const taskId = task.id;
  const { approvedSpec, pipeline } = await deps.store.getTaskExtra(taskId);
  if (!approvedSpec) return null;
  const committed = commitsSpec(task, pipeline);
  const url =
    committed && task.branch ? `https://github.com/${task.repo}/blob/${task.branch}/${approvedSpec.path}` : null;
  return {
    version: approvedSpec.version,
    path: committed ? approvedSpec.path : null,
    url,
    historyUrl: `${taskUrl(deps.config, taskId)}#spec`,
    by: approvedSpec.by,
    userName: approvedSpec.userName,
  };
}

interface PushTarget {
  settings: RepoSettings;
  /** null: the main repository. */
  key: string | null;
  defaultBranch: string;
  commits: { sha: string; subject: string }[];
  /** The remote branch must be at this commit before the push. undefined: overwrite. */
  lease?: string;
}

type Prepared = PushTarget & { conflict: string | null };

/**
 * The remote branch must be at the commit of the last push of the factory. Another commit is a push of a person,
 * and the force push of the mirror would remove it. A branch that the factory did not push yet has no check.
 */
async function preparePush(
  { mirror, store }: Deps,
  task: Task,
  settings: RepoSettings,
  key: string | null,
  branch: string,
  overwrite: boolean,
): Promise<Prepared> {
  const taskId = task.id;
  // The PR of a story goes to the epic branch.
  const { baseBranch: defaultBranch } = await baseOf(mirror, settings, task);
  const commits = await mirror.log(settings.repo, originRef(defaultBranch), branch);
  const base = { settings, key, defaultBranch, commits };
  if (overwrite) return { ...base, conflict: null };
  const pushed = await store.pushedSha(taskId, key);
  const remote = await mirror.remoteSha(settings, branch);
  if (pushed !== null && remote !== null && remote !== pushed) {
    return {
      ...base,
      conflict: `${settings.repo}: ${branch} is at ${shortSha(remote)}, the last push of the factory is ${shortSha(pushed)}`,
    };
  }
  // The lease closes the gap between the check and the push.
  return { ...base, lease: remote ?? '', conflict: null };
}

async function pushAndUpsert(
  { mirror, github, store }: Deps,
  taskId: number,
  t: PushTarget,
  branch: string,
  o: { title: string; draft: boolean; body: (commits: { sha: string; subject: string }[]) => string },
): Promise<{ number: number; url: string; created: boolean }> {
  const sha = await mirror.push(t.settings, branch, t.lease);
  await store.setPushedSha(taskId, t.key, sha);
  return github.upsertPullRequest(t.settings, {
    head: branch,
    base: t.defaultBranch,
    title: o.title,
    draft: o.draft,
    body: o.body(t.commits),
  });
}

/** A GitHub error does not stop the task. A repeated PR step does not reply to a thread two times. */
export async function answerReviews(
  allDeps: Deps,
  task: Task,
  pr: number,
  p: { prRound: number; draft: boolean; summaries: string[] },
): Promise<void> {
  const { config, store, github } = forTask(allDeps, task);
  const repo = repoOf(config, task.repo);
  const round = (await store.listPrReviews(task.id)).filter((r) => r.prRound === p.prRound);
  const reviews = round.filter((r) => r.author !== UNKNOWN_AUTHOR);
  const reviewers = [...new Set(reviews.map((r) => r.author))];
  const info = await store.prRoundInfo(task.id, p.prRound);
  const kinds = [...round, ...round.flatMap((r) => r.comments)].flatMap((x) => (x.kind ? [x.kind] : []));
  const counts = Object.fromEntries(TRIAGE_KINDS.map((k) => [k, kinds.filter((x) => x === k).length])) as Record<
    TriageKind,
    number
  >;
  const { approvedSpec } = info.route === 'spec' ? await store.getTaskExtra(task.id) : { approvedSpec: null };
  let replies = 0;
  for (const c of await store.unpostedPrReplies(task.id, p.prRound)) {
    const text = c.reply?.trim()
      ? `AI Factory: ${c.reply.trim()}`
      : `AI Factory: the agents gave no reply to this thread. See the comment of PR round ${p.prRound}.`;
    try {
      await github.replyToReviewComment(repo, pr, c.id, text);
      await store.markPrReplied(task.id, p.prRound, c.id);
      replies++;
    } catch (err) {
      log('github', `task ${task.id}: cannot reply to the review comment ${c.id}: ${errorMessage(err)}`);
    }
  }
  try {
    await github.comment(
      repo,
      pr,
      prRoundComment({
        ...p,
        reviewers,
        replies,
        taskUrl: taskUrl(config, task.id),
        triage: info.route ? { route: info.route, override: info.override, counts } : null,
        specVersion: approvedSpec?.version ?? null,
        answers: reviews.flatMap((r) =>
          r.kind === 'no_change' && r.reply?.trim() ? [{ question: r.body, answer: r.reply }] : [],
        ),
      }),
    );
  } catch (err) {
    log('github', `task ${task.id}: cannot comment on PR #${pr}: ${errorMessage(err)}`);
  }
  try {
    // In GitHub the PR then waits for the reviewer.
    await github.requestReviewers(repo, pr, reviewers);
  } catch (err) {
    log('github', `task ${task.id}: cannot request a review from ${reviewers.join(', ')}: ${errorMessage(err)}`);
  }
}

/**
 * The route "reply" of a PR round: the triage found only questions and remarks with no change.
 * The factory posts the replies of the triage and requests the review again. It does not push.
 */
export async function answerPrRound(
  allDeps: Deps,
  input: { taskId: number; prRound: number },
): Promise<{ note: string; ended?: 'merged' | 'closed' }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, github } = deps;
  if (!github.write || task.prNumber === null) {
    const why = task.prNumber === null ? 'no PR' : 'GitHub writes are off';
    const note = `PR round ${input.prRound}: only replies, no change of the code. Simulated replies (${why}).`;
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  const repo = repoOf(config, task.repo);
  const end = await github.pullRequestEnd(repo, task.prNumber);
  if (!end.open) {
    await store.setPrEnd(task.id, end);
    const ended = end.mergedAt ? 'merged' : 'closed';
    const note = `No replies: the PR #${task.prNumber} was ${ended} during PR round ${input.prRound}.`;
    log('pr', `task ${task.id}: ${note}`);
    return { note, ended };
  }
  await answerReviews(deps, task, task.prNumber, { prRound: input.prRound, draft: false, summaries: [] });
  await publishStatus(deps, input.taskId, 'pr_ready');
  const note = `PR round ${input.prRound}: only replies, no change of the code. The factory answered the review.`;
  log('pr', `task ${task.id}: ${note}`);
  return { note };
}

/** A GitHub error does not stop the task. */
async function announcePullRequests(
  allDeps: Deps,
  task: Task,
  all: { repo: string; url: string; created: boolean }[],
  draft: boolean,
): Promise<void> {
  const { config, store, github } = forTask(allDeps, task);
  // A story has no issue. The epic page shows its PR.
  if (task.kind === 'story') return;
  try {
    const repo = repoOf(config, task.repo);
    await github.setStatusLabel(repo, task.issueNumber, TASK_STATE_INFO.pr_ready.label);
    await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
    const created = all.filter((x) => x.created);
    if (created.length) {
      const kind = draft ? 'draft PR' : 'PR';
      const only = created.length === 1 ? created[0] : undefined;
      const list = created.map((x) => `- ${x.repo}: ${x.url}`).join('\n');
      await github.comment(
        repo,
        task.issueNumber,
        only && only.repo === task.repo
          ? `AI Factory opened ${draft ? 'a draft PR' : 'a PR'}: ${only.url}\n\nTask page: ${taskUrl(config, task.id)}`
          : `AI Factory opened a ${kind} in each changed repository:\n\n${list}\n\nTask page: ${taskUrl(config, task.id)}`,
      );
    }
  } catch (err) {
    log('github', `task ${task.id}: cannot publish the PR status: ${errorMessage(err)}`);
  }
}

/** With github.write: false, or with no branch (the simulated agent), it only records what a real run would do. */
export async function openPullRequest(
  allDeps: Deps,
  input: { taskId: number; draft: boolean; findings: Finding[]; prRound?: number; overwrite?: boolean },
): Promise<{ note: string; conflict?: string; ended?: 'merged' | 'closed' }> {
  const prRound = input.prRound ?? 0;
  const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
  const notes = input.findings.length - blocking;
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, github } = deps;

  const withBranches = await store.listTaskRepos(task.id);
  const branch = task.branch ?? withBranches[0]?.branch ?? null;
  if (!github.write || !branch) {
    const why = !branch ? 'no task branch' : 'GitHub writes are off';
    const note = input.draft
      ? `Simulated draft PR (${why}). Open findings: ${blocking}. Review notes: ${notes}.`
      : `Simulated PR (${why}). Review notes: ${notes}.`;
    log('pr', `task ${input.taskId}: ${note}`);
    // No PR, but the issue still gets the final status label.
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }

  const repo = repoOf(config, task.repo);
  if (prRound > 0 && task.prNumber !== null) {
    // A person can merge or close the PR during a PR round. A push then opens no new PR.
    const end = await github.pullRequestEnd(repo, task.prNumber);
    if (!end.open) {
      await store.setPrEnd(task.id, end);
      const ended = end.mergedAt ? 'merged' : 'closed';
      const note = `No push: the PR #${task.prNumber} was ${ended} during PR round ${prRound}.`;
      log('pr', `task ${task.id}: ${note}`);
      return { note, ended };
    }
  }
  const runs = await store.listRuns(task.id);
  const common = {
    issueNumber: task.issueNumber,
    taskUrl: taskUrl(config, task.id),
    draft: input.draft,
    codeSummaries: runs
      .filter((r) => r.role === 'code' && r.step !== SYNC_STEP && r.state === 'succeeded')
      .map((r) => ({ round: r.round, prRound: r.prRound, summary: r.summary ?? '' })),
    spec: await approvedSpecLink(deps, task),
    answers: specAnswers(await store.listSpecVersions(task.id)),
    instructions: (await store.listProblems(task.id)).flatMap((p) =>
      p.action === 'continue' && p.instruction ? [p.instruction] : [],
    ),
    ...(task.kind === 'story' && task.epicId !== null
      ? { story: { key: task.storyKey, epicUrl: taskUrl(config, task.epicId) } }
      : {}),
  };
  const overwrite = input.overwrite ?? false;
  const withTargets: Prepared[] = [];
  for (const w of repo.with) {
    if (!withBranches.some((x) => x.repo === w.repo)) continue;
    const settings = { repo: w.repo, auth: w.auth, label: repo.label };
    withTargets.push(await preparePush(deps, task, settings, w.repo, branch, overwrite));
  }
  const mainTarget = task.branch ? await preparePush(deps, task, repo, null, task.branch, overwrite) : null;
  const conflicts = [...withTargets, ...(mainTarget ? [mainTarget] : [])].flatMap((t) =>
    t.conflict ? [t.conflict] : [],
  );
  if (conflicts.length) {
    const conflict =
      `The task branch has commits that the factory did not push (${conflicts.join('; ')}). ` +
      'The push would remove them. "Retry" overwrites the branch. "Cancel" keeps it and stops the task.';
    log('pr', `task ${task.id}: ${conflict}`);
    return { note: conflict, conflict };
  }

  const opened: { repo: string; number: number; url: string; created: boolean }[] = [];
  // The PR of the main repository lists the PRs of the "with" repositories, so they come first.
  for (const t of withTargets) {
    if (!t.commits.length || t.key === null) continue;
    const pr = await pushAndUpsert(deps, task.id, t, branch, {
      title: task.title,
      draft: input.draft,
      body: (commits) => prBody({ ...common, partOf: `${task.repo}#${task.issueNumber}`, findings: [], commits }),
    });
    await store.setTaskRepoPr(task.id, t.key, pr.number, pr.url);
    opened.push({ repo: t.key, ...pr });
  }

  const evidence = prEvidence(runs);
  const related = opened.map((o) => ({ repo: o.repo, number: o.number, url: o.url }));
  const main =
    mainTarget && task.branch
      ? await pushAndUpsert(deps, task.id, mainTarget, task.branch, {
          title: task.title,
          draft: input.draft,
          body: (commits) => prBody({ ...common, findings: input.findings, commits, evidence, related }),
        })
      : null;
  const first = main ?? opened[0];
  if (!first) {
    const note = 'No PR: the task branches have no new commits.';
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  await store.setTaskPr(task.id, first.number, first.url);
  const all = [...(main ? [{ repo: task.repo, ...main }] : []), ...opened];
  await announcePullRequests(deps, task, all, input.draft);
  if (prRound > 0) {
    const summaries = runs
      .filter((r) => r.role === 'code' && r.step !== SYNC_STEP && r.state === 'succeeded' && r.prRound === prRound)
      .map((r) => r.summary ?? '');
    await answerReviews(deps, task, first.number, { prRound, draft: input.draft, summaries });
  }
  const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
  const open = input.draft ? blocking : 0;
  const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${open}. Review notes: ${notes}.`;
  log('pr', `task ${task.id}: ${note}`);
  return { note };
}

export function conflictRoundComment(r: SyncRepo): string {
  const files = r.conflictFiles.length
    ? `The factory resolved the conflicts in: ${r.conflictFiles.map((f) => `\`${f}\``).join(', ')}.`
    : 'The merge had no conflicts.';
  return (
    `AI Factory merged \`${r.baseBranch}\` at ${shortSha(r.baseSha)} into the task branch to resolve the conflict ` +
    `of this PR. ${files}`
  );
}

/**
 * After the push of the conflict round of a waiting PR. The poller sets the mark again on the next poll if GitHub
 * still reports a conflict. A failed comment does not fail the task.
 */
export async function finishConflictRound(allDeps: Deps, input: { taskId: number; repos: SyncRepo[] }): Promise<void> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, github } = deps;
  const main = repoOf(config, task.repo);
  const withRepos = await store.listTaskRepos(task.id);
  for (const r of input.repos) {
    const body = conflictRoundComment(r);
    const w = main.with.find((x) => x.repo === r.repo);
    let settings: RepoSettings | null = null;
    let pr: number | null = null;
    if (r.repo === task.repo) {
      settings = main;
      pr = task.prNumber;
    } else if (w) {
      settings = { repo: w.repo, auth: w.auth, label: main.label };
      pr = withRepos.find((x) => x.repo === r.repo)?.prNumber ?? null;
    }
    if (!github.write || !settings || pr === null) {
      log('pr', `task ${task.id}: no PR comment (${pr === null ? 'no PR' : 'GitHub writes are off'}): ${body}`);
      continue;
    }
    try {
      await github.comment(settings, pr, body);
    } catch (err) {
      log('github', `task ${task.id}: cannot comment on PR ${r.repo}#${pr}: ${errorMessage(err)}`);
    }
  }
  await store.setPrConflict(task.id, null);
}
