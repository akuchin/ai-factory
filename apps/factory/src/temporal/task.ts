import { findRepo } from '../config/select';
import { ApplicationFailure } from '@temporalio/common';
import { withPrefix } from '../domain/commit-message';
import {
  type ApprovalUser,
  issueLabel,
  type Pipeline,
  resolvePipeline,
  scriptRef,
  shortSha,
  type SpecApprovalKind,
  type SpecProblemAction,
  TASK_STATE_INFO,
  type TaskState,
} from '@ai-factory/shared';
import { SIMULATED_SHA } from '../domain/simulation';
import { agentFor } from '../config';
import { branchOf, epicBranchFor } from '../domain/branches';
import { originRef } from '../git/mirror';
import { PIPELINE_PATH } from '../pipeline/load';
import { buildRepoPipeline } from '../pipeline/repo-pipeline';
import { errorMessage, log } from '../util';
import { baseOf, type Deps, repoOf, requireTask, taskSettings, taskSpecPath } from './deps';
import { commitsSpec, taskUrl } from '../task-repo';
import { publishStatus } from '../tracker/publish-status';

export async function recordState(
  deps: Deps,
  input: {
    taskId: number;
    state: TaskState;
    step: string | null;
    round: number;
    note?: string;
    error?: string;
  },
): Promise<void> {
  await deps.store.tasks.setTaskState(input.taskId, { ...input, final: TASK_STATE_INFO[input.state].final });
  await publishStatus(deps, input.taskId, input.state, input.error);
}

type Built = { ok: true; pipeline: Pipeline } | { ok: false; error: string };

async function buildPipeline({ config, store, codeHost, agents }: Deps, taskId: number): Promise<Built> {
  const task = await requireTask(store, taskId);
  const repo = repoOf(config, task.repo);
  const reader = await codeHost.defaultBranchReader(repo);
  return buildRepoPipeline(config, repo, Object.keys(agents), {
    text: await reader.read(PIPELINE_PATH),
    read: reader.read,
    sha: reader.sha,
  });
}

export async function loadPipeline(deps: Deps, input: { taskId: number }): Promise<Built> {
  const task = await requireTask(deps.store, input.taskId);
  if (!findRepo(deps.config, task.repo)) {
    return { ok: false, error: `The repository ${task.repo} is not in factory.yaml.` };
  }
  const built = await buildPipeline(deps, input.taskId);
  if (!built.ok) return built;
  await deps.store.tasks.setTaskPipeline(input.taskId, built.pipeline);
  log('pipeline', `task ${input.taskId}: pipeline from ${built.pipeline.source}.`);
  return built;
}

function readFailed(taskId: number, error: string): { ok: false; error: string } {
  log('pipeline', `task ${taskId}: ${error}`);
  return { ok: false, error };
}

const scriptText = (c: { script: string } | null) => c?.script ?? null;

export async function refreshScripts(
  deps: Deps,
  input: { taskId: number; when?: 'retry' | 'round' },
): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }> {
  const { pipeline } = await deps.store.tasks.getTaskExtra(input.taskId);
  if (!pipeline) return { ok: true, changed: false };
  const when = input.when ?? 'retry';
  const prefix =
    when === 'retry'
      ? '"Retry" cannot read the check and prepare scripts:'
      : 'The new round cannot read the check and prepare scripts, so it uses the earlier scripts:';
  let built: Built;
  try {
    built = await buildPipeline(deps, input.taskId);
  } catch (err) {
    return readFailed(input.taskId, `${prefix} ${errorMessage(err)}`);
  }
  if (!built.ok) return readFailed(input.taskId, `${prefix} ${built.error}`);
  const { check, prepare } = built.pipeline;
  const changed =
    scriptText(check) !== scriptText(pipeline.check) || scriptText(prepare) !== scriptText(pipeline.prepare);
  await deps.store.tasks.setTaskPipeline(input.taskId, { ...pipeline, check, prepare });
  const refs = [check, prepare].map((c) => (c ? scriptRef(c) : 'none'));
  log(
    'pipeline',
    `task ${input.taskId}: ${when === 'retry' ? '"Retry"' : 'the new round'} read the check and prepare scripts (check ${refs[0]}, prepare ${refs[1]}).`,
  );
  return { ok: true, changed };
}

export async function addTaskWithRepos(deps: Deps, input: { taskId: number; repos: string[] }): Promise<void> {
  const { withRepos } = await deps.store.tasks.getTaskExtra(input.taskId);
  const stored = withRepos ?? [];
  const union = [...stored, ...input.repos.filter((p) => !stored.includes(p))];
  await deps.store.tasks.setTaskWithRepos(input.taskId, union);
  log('pipeline', `task ${input.taskId}: the agent asked for the repositories ${input.repos.join(', ')}.`);
}

export async function commitSpec(
  deps: Deps,
  input: {
    taskId: number;
    version: number;
    by?: SpecApprovalKind;
    user?: ApprovalUser | null;
    repos?: string[] | null;
  },
): Promise<{ path: string; sha: string }> {
  const { config, store, mirror, agents } = deps;
  const by = input.by ?? null;
  const user = input.user ?? null;
  const task = await requireTask(store, input.taskId);
  const latest = await store.spec.latestSpec(task.id);
  if (!latest || latest.version !== input.version) {
    throw ApplicationFailure.nonRetryable(`Spec v${input.version} is not the last version (v${latest?.version ?? 0}).`);
  }
  const { pipeline } = await store.tasks.getTaskExtra(task.id);
  const selecting = pipeline !== null && resolvePipeline(pipeline).withSelection === 'spec';
  const agentRepos = selecting ? ((await store.spec.getSpecVersion(task.id, input.version))?.repos ?? null) : null;
  const approvedRepos = selecting ? (input.repos ?? agentRepos ?? task.story?.repos ?? null) : null;
  if (selecting) await store.tasks.setTaskWithRepos(task.id, approvedRepos);
  const path = taskSpecPath(config, task, pipeline, task.kind === 'epic' ? 'epic' : '');
  const codeAgent = agents[pipeline?.code.agent ?? agentFor(config, repoOf(config, task.repo))];
  if (!codeAgent?.usesRepository) {
    await store.spec.setApprovedSpec(task.id, input.version, path, SIMULATED_SHA, by, user);
    return { path, sha: SIMULATED_SHA };
  }
  const repo = repoOf(config, task.repo);
  const { baseBranch } = await baseOf(mirror, repo, task);
  const branch = task.kind === 'epic' ? epicBranchFor(task) : branchOf(task);
  const what = task.kind === 'epic' ? 'plan' : 'spec';
  const sha = commitsSpec(task, pipeline)
    ? await mirror.commitFile(repo.repo, {
        branch,
        baseRef: originRef(baseBranch),
        path,
        content: latest.content.endsWith('\n') ? latest.content : `${latest.content}\n`,
        message: withPrefix(
          `Add the approved ${what} v${input.version} for ${issueLabel(task, false)}${task.storyKey ? ` (${task.storyKey})` : ''}\n\nTask page: ${taskUrl(config, task.id)}`,
          task.commitMessage,
        ),
        author: taskSettings(deps, task).gitAuthor,
      })
    : await mirror.createBranch(repo.repo, branch, originRef(baseBranch));
  await store.prs.setTaskBranch(task.id, branch, sha);
  await store.spec.setApprovedSpec(task.id, input.version, path, sha, by, user);
  log('spec', `task ${task.id}: spec v${input.version} approved on ${branch}, ${path} (${shortSha(sha)}).`);
  return { path, sha };
}

export async function recordDecision(
  { store }: Deps,
  input: { taskId: number; action: SpecProblemAction; instruction: string | null; specChanges: number },
): Promise<void> {
  await store.spec.resolveProblem(input.taskId, input.action, input.instruction);
  await store.spec.setSpecChanges(input.taskId, input.specChanges);
}

export async function acceptRecommended(
  { store }: Deps,
  input: { taskId: number; version: number },
): Promise<{ accepted: boolean }> {
  if ((await store.comments.openComments(input.taskId)).length) return { accepted: false };
  const spec = await store.spec.getSpecVersion(input.taskId, input.version);
  if (!spec?.questions) return { accepted: false };
  const answered = new Set(spec.answers.map((a) => a.questionId));
  await store.spec.saveAnswers(
    input.taskId,
    input.version,
    spec.questions
      .filter((q) => !answered.has(q.id))
      .map((q) => ({ questionId: q.id, choice: q.recommended, text: null, by: 'default' as const })),
  );
  log('spec', `task ${input.taskId}: no answer in time, took the recommended options of spec v${input.version}.`);
  return { accepted: true };
}
