import { ApplicationFailure } from '@temporalio/common';
import { type Pipeline, type SpecProblemAction, TASK_STATE_INFO, type TaskState } from '@ai-factory/shared';
import { SIMULATED_SHA } from '../agent/simulated';
import { agentFor } from '../config';
import { agentTraits } from '../agent/types';
import { buildPipeline, PIPELINE_PATH, PipelineError, specPathFor } from '../pipeline/load';
import { grantedSecrets } from '../secrets';
import { log } from '../util';
import { branchFor, type Deps, repoOf, requireTask, taskUrl } from './deps';
import { publishStatus } from './status';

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
  await deps.store.setTaskState(input.taskId, { ...input, final: TASK_STATE_INFO[input.state].final });
  // The PR activity publishes "pr_ready" with the PR link.
  if (input.state !== 'pr_ready') await publishStatus(deps, input.taskId, input.state, input.error);
}

/** A file that is not correct is a result, not an error: the workflow shows it and waits for "Retry". */
export async function loadPipeline(
  { config, store, github, agents }: Deps,
  input: { taskId: number },
): Promise<{ ok: true; pipeline: Pipeline } | { ok: false; error: string }> {
  const task = await requireTask(store, input.taskId);
  const repo = repoOf(config, task.repo);
  const reader = await github.defaultBranchReader(repo);
  const text = await reader.read(PIPELINE_PATH);
  try {
    const pipeline = await buildPipeline(text, {
      defaultAgent: agentFor(config, repo),
      agents: Object.keys(agents),
      readFile: reader.read,
      source: text === null ? 'default' : `${PIPELINE_PATH}@${reader.sha.slice(0, 7)}`,
      grantedSecrets: grantedSecrets(config, repo),
    });
    await store.setTaskPipeline(task.id, pipeline);
    log('pipeline', `task ${task.id}: pipeline from ${pipeline.source}.`);
    return { ok: true, pipeline };
  } catch (err) {
    if (err instanceof PipelineError) return { ok: false, error: err.message };
    throw err;
  }
}

/** The agent does not commit the spec. */
export async function commitSpec(
  { config, store, mirror, agents }: Deps,
  input: { taskId: number; version: number },
): Promise<{ path: string; sha: string }> {
  const task = await requireTask(store, input.taskId);
  const latest = await store.latestSpec(task.id);
  if (!latest || latest.version !== input.version) {
    throw ApplicationFailure.nonRetryable(`Spec v${input.version} is not the last version (v${latest?.version ?? 0}).`);
  }
  const { pipeline } = await store.getTaskExtra(task.id);
  const path = specPathFor(pipeline?.specPath ?? '', task.issueNumber, task.title);
  const codeAgent = agents[pipeline?.code.agent ?? agentFor(config, repoOf(config, task.repo))];
  if (!codeAgent || !agentTraits(codeAgent).usesRepository) {
    // The simulated agent has no repository. Only record the approval.
    await store.setApprovedSpec(task.id, input.version, path, SIMULATED_SHA);
    return { path, sha: SIMULATED_SHA };
  }
  const repo = repoOf(config, task.repo);
  const { defaultBranch } = await mirror.fetch(repo);
  const branch = branchFor(task.issueNumber);
  const sha = await mirror.commitFile(repo.repo, {
    branch,
    baseRef: `refs/remotes/origin/${defaultBranch}`,
    path,
    content: latest.content.endsWith('\n') ? latest.content : `${latest.content}\n`,
    message: `Add the approved spec v${input.version} for #${task.issueNumber}\n\nTask page: ${taskUrl(config, task.id)}`,
    author: repo.gitAuthor ?? config.gitAuthor,
  });
  await store.setTaskBranch(task.id, branch, sha);
  await store.setApprovedSpec(task.id, input.version, path, sha);
  log('spec', `task ${task.id}: committed spec v${input.version} to ${branch} as ${path} (${sha.slice(0, 7)}).`);
  return { path, sha };
}

export async function recordDecision(
  { store }: Deps,
  input: { taskId: number; action: SpecProblemAction; instruction: string | null; specChanges: number },
): Promise<void> {
  await store.resolveProblem(input.taskId, input.action, input.instruction);
  await store.setSpecChanges(input.taskId, input.specChanges);
}
