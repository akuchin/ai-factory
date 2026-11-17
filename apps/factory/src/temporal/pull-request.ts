import { type Finding, TASK_STATE_INFO } from '@ai-factory/shared';
import { originRef } from '../git/mirror';
import type { RepoSettings } from '../github/github';
import { prBody, prEvidence, specAnswers } from '../github/pr';
import { errorMessage, log } from '../util';
import { type Deps, repoOf, requireTask, type Task, taskUrl } from './deps';
import { publishStatus } from './status';

async function approvedSpecLink(deps: Deps, taskId: number, repo: string, branch: string | null) {
  const { approvedSpec } = await deps.store.getTaskExtra(taskId);
  if (!approvedSpec) return null;
  const url = branch ? `https://github.com/${repo}/blob/${branch}/${approvedSpec.path}` : null;
  return {
    version: approvedSpec.version,
    path: approvedSpec.path,
    url,
    historyUrl: `${taskUrl(deps.config, taskId)}#spec`,
    by: approvedSpec.by,
  };
}

/** With skipEmpty and no new commits, it does nothing and returns null. */
async function pushAndUpsert(
  { mirror, github }: Deps,
  settings: RepoSettings,
  branch: string,
  o: {
    title: string;
    draft: boolean;
    skipEmpty: boolean;
    body: (commits: { sha: string; subject: string }[]) => string;
  },
): Promise<{ number: number; url: string; created: boolean } | null> {
  const { defaultBranch } = await mirror.fetch(settings);
  const commits = await mirror.log(settings.repo, originRef(defaultBranch), branch);
  if (o.skipEmpty && !commits.length) return null;
  await mirror.push(settings, branch);
  return github.upsertPullRequest(settings, {
    head: branch,
    base: defaultBranch,
    title: o.title,
    draft: o.draft,
    body: o.body(commits),
  });
}

/** A GitHub error does not stop the task. */
async function announcePullRequests(
  deps: Deps,
  task: Task,
  all: { repo: string; url: string; created: boolean }[],
  draft: boolean,
): Promise<void> {
  const { config, store, github } = deps;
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
  deps: Deps,
  input: { taskId: number; draft: boolean; findings: Finding[] },
): Promise<{ note: string }> {
  const { config, store, github } = deps;
  const blocking = input.findings.filter((f) => f.severity === 'blocking').length;
  const notes = input.findings.length - blocking;
  const task = await requireTask(store, input.taskId);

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
  const runs = await store.listRuns(task.id);
  const common = {
    issueNumber: task.issueNumber,
    taskUrl: taskUrl(config, task.id),
    draft: input.draft,
    codeSummaries: runs
      .filter((r) => r.role === 'code' && r.state === 'succeeded')
      .map((r) => ({ round: r.round, summary: r.summary ?? '' })),
    spec: await approvedSpecLink(deps, task.id, task.repo, task.branch),
    answers: specAnswers(await store.listSpecVersions(task.id)),
    instructions: (await store.listProblems(task.id)).flatMap((p) =>
      p.action === 'continue' && p.instruction ? [p.instruction] : [],
    ),
  };
  const opened: { repo: string; number: number; url: string; created: boolean }[] = [];

  // The PR of the main repository lists the PRs of the "with" repositories, so they come first.
  for (const w of repo.with) {
    if (!withBranches.some((x) => x.repo === w.repo)) continue;
    const pr = await pushAndUpsert(deps, { repo: w.repo, tokenEnv: w.tokenEnv, label: repo.label }, branch, {
      title: task.title,
      draft: input.draft,
      skipEmpty: true,
      body: (commits) => prBody({ ...common, partOf: `${task.repo}#${task.issueNumber}`, findings: [], commits }),
    });
    if (!pr) continue;
    await store.setTaskRepoPr(task.id, w.repo, pr.number, pr.url);
    opened.push({ repo: w.repo, ...pr });
  }

  const evidence = prEvidence(runs);
  const related = opened.map((o) => ({ repo: o.repo, number: o.number, url: o.url }));
  const main = task.branch
    ? await pushAndUpsert(deps, repo, task.branch, {
        title: task.title,
        draft: input.draft,
        skipEmpty: false,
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
  const prs = all.map((x) => `${x.repo}#${x.number}`).join(', ');
  const open = input.draft ? blocking : 0;
  const note = `${input.draft ? 'Draft PR' : 'PR'} ${prs}. Open findings: ${open}. Review notes: ${notes}.`;
  log('pr', `task ${task.id}: ${note}`);
  return { note };
}
