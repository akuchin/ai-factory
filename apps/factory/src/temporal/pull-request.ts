import { type Finding, issueLabel, shortSha, TASK_STATE_INFO, TRIAGE_KINDS, type TriageKind } from '@ai-factory/shared';
import { SYNC_STEP } from '../agent/types';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../github/github';
import { prBody, prEvidence, prRoundComment, specAnswers } from '../github/pr';
import { errorMessage, log } from '../util';
import type { PrTarget } from '../domain/pr';
import { prTitle, type Task } from '../domain/task';
import {
  baseOf,
  commitsSpec,
  type Deps,
  forTask,
  leadIsMain,
  leadRepoOf,
  leadSettings,
  repoOf,
  requireTask,
  taskSettings,
  taskUrl,
} from './deps';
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
  const defaultBranch = synced?.baseBranch ?? (await baseOf(mirror, settings, task)).baseBranch;
  const pushed = overwrite ? null : await store.pushedSha(taskId, key);
  const remote = overwrite ? null : await mirror.fetchBranch(settings, branch);
  const taken =
    pushed !== null && remote !== null && remote !== pushed
      ? await mirror.takeRemoteMerges(settings.repo, {
          branch,
          remoteRef: originRef(branch),
          pushed,
          baseRef: originRef(defaultBranch),
          message: `Merge ${branch} into ${branch}`,
          author: taskSettings(deps, task).gitAuthor,
        })
      : null;
  const commits = await mirror.log(settings.repo, originRef(defaultBranch), branch);
  const base = { settings, key, defaultBranch, commits };
  if (overwrite) return { ...base, conflict: null };
  if (pushed !== null && remote !== null && taken && (taken.result === 'foreign' || taken.result === 'conflict')) {
    return {
      ...base,
      conflict: `${settings.repo}: ${branch} is at ${shortSha(remote)}, the last push of the factory is ${shortSha(pushed)}`,
    };
  }
  return { ...base, lease: remote ?? '', conflict: null };
}

async function pushAndUpsert(
  { mirror, codeHost, store }: Deps,
  taskId: number,
  t: PushTarget,
  branch: string,
  o: {
    title: string;
    draft: boolean;
    enforceBase: boolean;
    body: (commits: { sha: string; subject: string }[]) => string;
  },
): Promise<{ number: number; url: string; created: boolean }> {
  const sha = await mirror.push(t.settings, branch, t.lease);
  await store.setPushedSha(taskId, t.key, sha);
  return codeHost.upsertPullRequest(t.settings, {
    head: branch,
    base: t.defaultBranch,
    title: o.title,
    draft: o.draft,
    ...(o.enforceBase ? { enforceBase: true } : {}),
    body: o.body(t.commits),
  });
}

export async function answerReviews(
  allDeps: Deps,
  task: Task,
  pr: number,
  p: { prRound: number; draft: boolean; summaries: string[] },
  leadRepo?: RepoSettings,
): Promise<void> {
  const { config, store, codeHost } = forTask(allDeps, task);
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
  const round = (await store.listPrReviews(task.id)).filter((r) => r.prRound === p.prRound);
  const reviewersByPr = new Map<string, string[]>();
  for (const r of await store.prRoundReviewers(task.id, p.prRound)) {
    if (r.author === UNKNOWN_AUTHOR) continue;
    const key = prKey(targetOf(r));
    reviewersByPr.set(key, [...new Set([...(reviewersByPr.get(key) ?? []), r.author])]);
  }
  const reviewers = [...new Set([...reviewersByPr.values()].flat())];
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
    const target = targetOf(c);
    try {
      await codeHost.replyToReviewComment(target.repo, target.number, c.id, text);
      await store.markPrReplied(task.id, p.prRound, c.id);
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

export async function answerPrRound(
  allDeps: Deps,
  input: { taskId: number; prRound: number },
): Promise<{ note: string; ended?: 'merged' | 'closed' }> {
  const task = await requireTask(allDeps.store, input.taskId);
  const deps = forTask(allDeps, task);
  const { config, store, codeHost } = deps;
  if (!codeHost.write || task.prNumber === null) {
    const why = task.prNumber === null ? 'no PR' : 'GitHub writes are off';
    const note = `PR round ${input.prRound}: only replies, no change of the code. Simulated replies (${why}).`;
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  const end = await codeHost.pullRequestEnd(leadRepoOf(config, task), task.prNumber);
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

async function announcePullRequests(
  allDeps: Deps,
  task: Task,
  all: { repo: string; url: string; created: boolean }[],
  draft: boolean,
): Promise<void> {
  const { config, store, tracker } = forTask(allDeps, task);
  if (task.kind === 'story') return;
  try {
    const repo = repoOf(config, task.repo);
    await tracker.setStatus(repo, task.issueKey, 'pr-ready');
    await store.setStatusLabel(task.id, TASK_STATE_INFO.pr_ready.label);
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

  const withBranches = await store.listTaskRepos(task.id);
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

  const repo = repoOf(config, task.repo);
  if (prRound > 0 && task.prNumber !== null) {
    const end = await codeHost.pullRequestEnd(leadRepoOf(config, task), task.prNumber);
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
    issue: task,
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
    const settings = { repo: w.repo, auth: w.auth, label: repo.label, authors: repo.authors };
    withTargets.push(
      await preparePush(
        deps,
        task,
        settings,
        w.repo,
        branch,
        overwrite,
        input.repos?.find((r) => r.repo === w.repo),
      ),
    );
  }
  const mainTarget = task.branch
    ? await preparePush(
        deps,
        task,
        repo,
        null,
        task.branch,
        overwrite,
        input.repos?.find((r) => r.repo === task.repo),
      )
    : null;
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

  const evidence = prEvidence(runs);
  const mainChanged = mainTarget !== null && task.branch !== null && mainTarget.commits.length > 0;
  const withChanged = withTargets.filter((t) => t.commits.length && t.key !== null);
  const leadWith = mainChanged ? null : (withChanged[0] ?? null);
  const opened: { repo: string; number: number; url: string; created: boolean }[] = [];
  const openWith = async (t: Prepared, extra: Partial<Parameters<typeof prBody>[0]>) => {
    const pr = await pushAndUpsert(deps, task.id, t, branch, {
      title: prTitle(task),
      draft: input.draft,
      enforceBase: task.kind === 'task' && task.baseBranch !== null,
      body: (commits) => prBody({ ...common, partOf: issueLabel(task), findings: [], commits, ...extra }),
    });
    await store.setTaskRepoPr(task.id, t.key ?? '', pr.number, pr.url);
    return { repo: t.key ?? '', ...pr };
  };
  for (const t of withChanged) {
    if (t === leadWith) continue;
    opened.push(await openWith(t, { mainCloses: mainChanged }));
  }
  const related = opened.map((o) => ({ repo: o.repo, number: o.number, url: o.url }));
  let main: { number: number; url: string; created: boolean } | null = null;
  let lead: { repo: string; number: number; url: string; created: boolean } | undefined;
  if (mainChanged && mainTarget && task.branch) {
    main = await pushAndUpsert(deps, task.id, mainTarget, task.branch, {
      title: prTitle(task),
      draft: input.draft,
      enforceBase: task.kind === 'task' && task.baseBranch !== null,
      body: (commits) => prBody({ ...common, findings: input.findings, commits, evidence, related }),
    });
    lead = { repo: task.repo, ...main };
  } else if (leadWith) {
    lead = await openWith(leadWith, {
      closes: issueLabel(task),
      findings: input.findings,
      evidence,
      related,
    });
    opened.push(lead);
  }
  if (!lead) {
    const note = 'No PR: the task branches have no new commits.';
    log('pr', `task ${task.id}: ${note}`);
    await publishStatus(deps, input.taskId, 'pr_ready');
    return { note };
  }
  const leadRepo = leadSettings(repo, lead.repo === task.repo ? null : lead.repo);
  await store.setTaskPr(task.id, lead.number, lead.url, lead.repo === task.repo ? null : lead.repo);
  const all = [...(main ? [{ repo: task.repo, ...main }] : []), ...opened];
  await announcePullRequests(deps, task, all, input.draft);
  if (prRound > 0) {
    const summaries = runs
      .filter((r) => r.role === 'code' && r.step !== SYNC_STEP && r.state === 'succeeded' && r.prRound === prRound)
      .map((r) => r.summary ?? '');
    await answerReviews(deps, task, lead.number, { prRound, draft: input.draft, summaries }, leadRepo);
  }
  const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
  const open = input.draft ? blocking : 0;
  const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${open}. Review notes: ${notes}.`;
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
  const withRepos = await store.listTaskRepos(task.id);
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
  await store.setPrConflict(task.id, null);
}
