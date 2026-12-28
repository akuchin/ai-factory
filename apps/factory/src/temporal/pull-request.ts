import { type Finding, issueLabel, shortSha, TASK_STATE_INFO, TRIAGE_KINDS, type TriageKind } from '@ai-factory/shared';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../config/repo-settings';
import { prBody, prEvidence, prRoundComment, specAnswers } from '../github/pr';
import { errorMessage, log } from '../util';
import type { PrTarget } from '../domain/pr';
import { prTitle, type Task } from '../domain/task';
import { baseOf, type Deps, forTask, leadRepoOf, repoOf, requireTask } from './deps';
import { failedShotsNote, screenshotUploader } from './screenshots';
import { commitsSpec, leadIsMain, leadSettings, taskUrl } from '../task-repo';
import { UNKNOWN_AUTHOR } from './pr-review';
import { publishStatus } from '../tracker/publish-status';
import { type SyncRepo, takeRemote } from './sync';

async function approvedSpecLink(deps: Deps, task: Task) {
  const taskId = task.id;
  const { approvedSpec, pipeline } = await deps.store.tasks.getTaskExtra(taskId);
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
  key: string | null;
  defaultBranch: string;
  commits: { sha: string; subject: string }[];
  lease?: string;
}

type Prepared = PushTarget & { conflict: string | null };

async function preparePush(
  deps: Deps,
  task: Task,
  settings: RepoSettings,
  key: string | null,
  branch: string,
  overwrite: boolean,
  synced: SyncRepo | undefined,
): Promise<Prepared> {
  const { mirror, store } = deps;
  const taskId = task.id;
  const base = synced
    ? { baseBranch: synced.baseBranch, baseSha: synced.baseSha, defaultBranch: synced.baseBranch }
    : await baseOf(mirror, settings, task);
  const defaultBranch = base.baseBranch;
  const pushed = overwrite ? null : await store.prs.pushedSha(taskId, key);
  const remote = overwrite ? null : await mirror.fetchBranch(settings, branch);
  const taken =
    pushed !== null && remote !== null && remote !== pushed
      ? await takeRemote(deps, task, { settings, key, base }, branch)
      : null;
  const commits = await mirror.log(settings.repo, originRef(defaultBranch), branch);
  const target = { settings, key, defaultBranch, commits };
  if (overwrite) return { ...target, conflict: null };
  if (pushed !== null && remote !== null && taken && (taken.result === 'foreign' || taken.result === 'conflict')) {
    return {
      ...target,
      conflict: `${settings.repo}: ${branch} is at ${shortSha(remote)}, the last push of the factory is ${shortSha(pushed)}`,
    };
  }
  return { ...target, lease: remote ?? '', conflict: null };
}

async function pushAndUpsert(
  { mirror, codeHost, store }: Deps,
  taskId: number,
  t: PushTarget,
  branch: string,
  o: { title: string; draft: boolean; body: (commits: { sha: string; subject: string }[]) => string | Promise<string> },
): Promise<{ number: number; url: string; created: boolean }> {
  const sha = await mirror.push(t.settings, branch, t.lease);
  await store.prs.setPushedSha(taskId, t.key, sha);
  return codeHost.upsertPullRequest(t.settings, {
    head: branch,
    base: t.defaultBranch,
    title: o.title,
    draft: o.draft,
    body: await o.body(t.commits),
  });
}

export async function answerReviews(
  deps: Deps,
  task: Task,
  pr: number,
  p: { prRound: number; draft: boolean; summaries: string[] },
  leadRepo?: RepoSettings,
): Promise<void> {
  const { config, store, codeHost } = deps;
  const main = repoOf(config, task.repo);
  const lead = { repo: leadRepo ?? leadRepoOf(config, task), number: pr };
  const targets = new Map<string, { repo: RepoSettings; number: number }>([[prKey(lead), lead]]);
  const targetOf = (t: PrTarget) => {
    if (t.prRepo === null || t.prNumber === null) return lead;
    const target = { repo: t.prRepo === lead.repo.repo ? lead.repo : leadSettings(main, t.prRepo), number: t.prNumber };
    const key = prKey(target);
    if (!targets.has(key)) targets.set(key, target);
    return targets.get(key) ?? target;
  };
  const round = (await store.prs.listPrReviews(task.id)).filter((r) => r.prRound === p.prRound);
  const reviewersByPr = new Map<string, string[]>();
  for (const r of await store.prs.prRoundReviewers(task.id, p.prRound)) {
    if (r.author === UNKNOWN_AUTHOR) continue;
    const key = prKey(targetOf(r));
    reviewersByPr.set(key, [...new Set([...(reviewersByPr.get(key) ?? []), r.author])]);
  }
  const reviewers = [...new Set([...reviewersByPr.values()].flat())];
  const info = await store.prs.prRoundInfo(task.id, p.prRound);
  const kinds = [...round, ...round.flatMap((r) => r.comments)].flatMap((x) => (x.kind ? [x.kind] : []));
  const counts = Object.fromEntries(TRIAGE_KINDS.map((k) => [k, kinds.filter((x) => x === k).length])) as Record<
    TriageKind,
    number
  >;
  const { approvedSpec } = info.route === 'spec' ? await store.tasks.getTaskExtra(task.id) : { approvedSpec: null };
  let replies = 0;
  for (const c of await store.prs.unpostedPrReplies(task.id, p.prRound)) {
    const text = c.reply?.trim()
      ? `AI Factory: ${c.reply.trim()}`
      : `AI Factory: the agents gave no reply to this thread. See the comment of PR round ${p.prRound}.`;
    const target = targetOf(c);
    try {
      await codeHost.replyToReviewComment(target.repo, target.number, c.id, text);
      await store.prs.markPrReplied(task.id, p.prRound, c.id);
      replies++;
    } catch (err) {
      log('github', `task ${task.id}: cannot reply to the review comment ${c.id}: ${errorMessage(err)}`);
    }
  }
  const comment = prRoundComment({
    ...p,
    reviewers,
    replies,
    taskUrl: taskUrl(config, task.id),
    triage: info.route ? { route: info.route, override: info.override, counts } : null,
    specVersion: approvedSpec?.version ?? null,
    answers: round.flatMap((r) =>
      r.author !== UNKNOWN_AUTHOR && r.kind === 'no_change' && r.reply?.trim()
        ? [{ question: r.body, answer: r.reply }]
        : [],
    ),
  });
  for (const [key, target] of targets) {
    if (target !== lead && !reviewersByPr.has(key)) continue;
    try {
      await codeHost.commentOnPullRequest(target.repo, target.number, comment);
    } catch (err) {
      log('github', `task ${task.id}: cannot comment on PR ${key}: ${errorMessage(err)}`);
    }
    const logins = reviewersByPr.get(key) ?? [];
    if (!logins.length) continue;
    try {
      await codeHost.requestReviewers(target.repo, target.number, logins);
    } catch (err) {
      log('github', `task ${task.id}: cannot request a review from ${logins.join(', ')}: ${errorMessage(err)}`);
    }
  }
}

const prKey = (t: { repo: RepoSettings; number: number }) => `${t.repo.repo}#${t.number}`;

export async function prEnded(
  { config, store, codeHost }: Deps,
  task: Task & { prNumber: number },
): Promise<'merged' | 'closed' | null> {
  const end = await codeHost.pullRequestEnd(leadRepoOf(config, task), task.prNumber);
  if (end.open) return null;
  await store.prs.setPrEnd(task.id, end);
  return end.mergedAt ? 'merged' : 'closed';
}

export const hasPr = (task: Task): task is Task & { prNumber: number } => task.prNumber !== null;

export async function answerPrRound(
  allDeps: Deps,
  input: { taskId: number; prRound: number },
): Promise<{ note: string; ended?: 'merged' | 'closed' }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { codeHost } = deps;
  if (!codeHost.write || !hasPr(task)) {
    const why = !hasPr(task) ? 'no PR' : 'GitHub writes are off';
    const note = `PR round ${input.prRound}: only replies, no change of the code. Simulated replies (${why}).`;
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  const ended = await prEnded(deps, task);
  if (ended) {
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

async function announcePullRequests(
  deps: Deps,
  task: Task,
  all: { repo: string; url: string; created: boolean }[],
  draft: boolean,
): Promise<void> {
  const { config, store, tracker } = deps;
  if (task.kind === 'story') return;
  try {
    const repo = repoOf(config, task.repo);
    await tracker.setStatus(repo, task.issueKey, 'pr-ready');
    await store.tasks.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
    const created = all.filter((x) => x.created);
    if (created.length) {
      const kind = draft ? 'draft PR' : 'PR';
      const only = created.length === 1 ? created[0] : undefined;
      const list = created.map((x) => `- ${x.repo}: ${x.url}`).join('\n');
      await tracker.comment(
        repo,
        task.issueKey,
        only && only.repo === task.repo
          ? `AI Factory opened ${draft ? 'a draft PR' : 'a PR'}: ${only.url}\n\nTask page: ${taskUrl(config, task.id)}`
          : `AI Factory opened a ${kind} in each changed repository:\n\n${list}\n\nTask page: ${taskUrl(config, task.id)}`,
      );
    }
  } catch (err) {
    log('github', `task ${task.id}: cannot publish the PR status: ${errorMessage(err)}`);
  }
}

type TaskRun = Awaited<ReturnType<Deps['store']['runs']['listRuns']>>[number];

const codeRuns = (runs: TaskRun[]): TaskRun[] =>
  runs.filter((r) => r.role === 'code' && r.kind === 'agent' && r.state === 'succeeded');

interface OpenedPr {
  repo: string;
  number: number;
  url: string;
  created: boolean;
}

async function prepareTargets(
  deps: Deps,
  task: Task,
  branch: string,
  overwrite: boolean,
  synced: SyncRepo[],
): Promise<Prepared[]> {
  const repo = repoOf(deps.config, task.repo);
  const withBranches = await deps.store.prs.listTaskRepos(task.id);
  const syncedOf = (name: string) => synced.find((r) => r.repo === name);
  const targets: Prepared[] = [];
  for (const w of repo.with) {
    if (!withBranches.some((x) => x.repo === w.repo)) continue;
    const settings = leadSettings(repo, w.repo);
    targets.push(await preparePush(deps, task, settings, w.repo, branch, overwrite, syncedOf(w.repo)));
  }
  if (task.branch) targets.push(await preparePush(deps, task, repo, null, task.branch, overwrite, syncedOf(task.repo)));
  return targets;
}

async function bodyFacts(deps: Deps, task: Task, runs: TaskRun[], draft: boolean) {
  const { config, store } = deps;
  return {
    issue: task,
    taskUrl: taskUrl(config, task.id),
    draft,
    codeSummaries: codeRuns(runs).map((r) => ({ round: r.round, prRound: r.prRound, summary: r.summary ?? '' })),
    spec: await approvedSpecLink(deps, task),
    answers: specAnswers(await store.spec.listSpecVersions(task.id)),
    instructions: (await store.spec.listProblems(task.id)).flatMap((p) =>
      p.action === 'continue' && p.instruction ? [p.instruction] : [],
    ),
    ...(task.kind === 'story' && task.epicId !== null
      ? { story: { key: task.storyKey, epicUrl: taskUrl(config, task.epicId) } }
      : {}),
  };
}

async function openChanged(
  deps: Deps,
  task: Task,
  branch: string,
  targets: Prepared[],
  runs: TaskRun[],
  o: { draft: boolean; findings: Finding[] },
): Promise<{ lead: OpenedPr | null; all: OpenedPr[]; failedShots: number }> {
  const changed = targets.filter((t) => t.commits.length);
  const main = changed.find((t) => t.key === null) ?? null;
  const leadTarget = main ?? changed[0];
  if (!leadTarget) return { lead: null, all: [], failedShots: 0 };
  const facts = await bodyFacts(deps, task, runs, o.draft);
  const uploader = screenshotUploader(deps, leadTarget.settings, task.branchPrefix);
  const published = async () => {
    const parts: { title: string; text: string }[] = [];
    for (const e of prEvidence(runs)) {
      const { text } = await uploader.publish({ taskId: task.id, runId: e.runId }, e.text);
      parts.push({ title: e.title, text });
    }
    return parts;
  };
  const open = async (
    t: Prepared,
    extra: Partial<Parameters<typeof prBody>[0]>,
    evidence?: () => Promise<{ title: string; text: string }[]>,
  ): Promise<OpenedPr> => {
    const pr = await pushAndUpsert(deps, task.id, t, branch, {
      title: prTitle(task),
      draft: o.draft,
      body: async (commits) =>
        prBody({ ...facts, findings: [], commits, ...extra, ...(evidence ? { evidence: await evidence() } : {}) }),
    });
    if (t.key !== null) await deps.store.prs.setTaskRepoPr(task.id, t.key, pr.number, pr.url);
    return { repo: t.key ?? task.repo, ...pr };
  };
  const partOf = issueLabel(task);
  const others: OpenedPr[] = [];
  for (const t of changed) {
    if (t !== leadTarget) others.push(await open(t, { partOf, mainCloses: main !== null }));
  }
  const lead = await open(
    leadTarget,
    {
      ...(main ? {} : { partOf, closes: partOf }),
      findings: o.findings,
      related: others.map(({ repo, number, url }) => ({ repo, number, url })),
    },
    published,
  );
  return { lead, all: main ? [lead, ...others] : [...others, lead], failedShots: uploader.failed };
}

export async function openPullRequest(
  allDeps: Deps,
  input: {
    taskId: number;
    draft: boolean;
    findings: Finding[];
    prRound?: number;
    overwrite?: boolean;
    repos?: SyncRepo[];
  },
): Promise<{ note: string; conflict?: string; ended?: 'merged' | 'closed' }> {
  const prRound = input.prRound ?? 0;
  const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
  const notes = input.findings.length - blocking;
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost } = deps;

  const withBranches = await store.prs.listTaskRepos(task.id);
  const branch = task.branch ?? withBranches[0]?.branch ?? null;
  if (!codeHost.write || !branch) {
    const why = !branch ? 'no task branch' : 'GitHub writes are off';
    const note = input.draft
      ? `Simulated draft PR (${why}). Open findings: ${blocking}. Review notes: ${notes}.`
      : `Simulated PR (${why}). Review notes: ${notes}.`;
    log('pr', `task ${input.taskId}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }

  if (prRound > 0 && hasPr(task)) {
    const ended = await prEnded(deps, task);
    if (ended) {
      const note = `No push: the PR #${task.prNumber} was ${ended} during PR round ${prRound}.`;
      log('pr', `task ${task.id}: ${note}`);
      return { note, ended };
    }
  }
  const targets = await prepareTargets(deps, task, branch, input.overwrite ?? false, input.repos ?? []);
  const conflicts = targets.flatMap((t) => (t.conflict ? [t.conflict] : []));
  if (conflicts.length) {
    const conflict =
      `The task branch has commits that the factory did not push (${conflicts.join('; ')}). ` +
      'The push would remove them. "Retry" overwrites the branch. "Cancel" keeps it and stops the task.';
    log('pr', `task ${task.id}: ${conflict}`);
    return { note: conflict, conflict };
  }

  const runs = await store.runs.listRuns(task.id);
  const { lead, all, failedShots } = await openChanged(deps, task, branch, targets, runs, input);
  if (!lead) {
    const note = 'No PR: the task branches have no new commits.';
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  const prRepo = lead.repo === task.repo ? null : lead.repo;
  await store.prs.setTaskPr(task.id, lead.number, lead.url, prRepo);
  await announcePullRequests(deps, task, all, input.draft);
  if (prRound > 0) {
    const summaries = codeRuns(runs)
      .filter((r) => r.prRound === prRound)
      .map((r) => r.summary ?? '');
    const leadRepo = leadSettings(repoOf(config, task.repo), prRepo);
    await answerReviews(deps, task, lead.number, { prRound, draft: input.draft, summaries }, leadRepo);
  }
  const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
  const open = input.draft ? blocking : 0;
  const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${open}. Review notes: ${notes}.${failedShotsNote(failedShots)}`;
  log('pr', `task ${task.id}: ${note}`);
  return { note };
}

function conflictRoundComment(r: SyncRepo): string {
  const files = r.conflictFiles.length
    ? `The factory resolved the conflicts in: ${r.conflictFiles.map((f) => `\`${f}\``).join(', ')}.`
    : 'The merge had no conflicts.';
  return (
    `AI Factory merged \`${r.baseBranch}\` at ${shortSha(r.baseSha)} into the task branch to resolve the conflict ` +
    `of this PR. ${files}`
  );
}

export async function finishConflictRound(allDeps: Deps, input: { taskId: number; repos: SyncRepo[] }): Promise<void> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost } = deps;
  const main = repoOf(config, task.repo);
  const withRepos = await store.prs.listTaskRepos(task.id);
  for (const r of input.repos) {
    const body = conflictRoundComment(r);
    const w = main.with.find((x) => x.repo === r.repo);
    let settings: RepoSettings | null = null;
    let pr: number | null = null;
    if (r.repo === task.repo) {
      settings = main;
      pr = leadIsMain(task) ? task.prNumber : null;
    } else if (w) {
      settings = leadSettings(main, w.repo);
      pr = withRepos.find((x) => x.repo === r.repo)?.prNumber ?? null;
    }
    if (!codeHost.write || !settings || pr === null) {
      log('pr', `task ${task.id}: no PR comment (${pr === null ? 'no PR' : 'GitHub writes are off'}): ${body}`);
      continue;
    }
    try {
      await codeHost.commentOnPullRequest(settings, pr, body);
    } catch (err) {
      log('github', `task ${task.id}: cannot comment on PR ${r.repo}#${pr}: ${errorMessage(err)}`);
    }
  }
  await store.prs.setPrConflict(task.id, null);
}
