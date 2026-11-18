import { ApplicationFailure } from '@temporalio/common';
import type { Finding, PipelineCheck, PipelineStep, PrRoute, RunOutcome } from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import type { Config } from '../config';
import type { Store, Task } from '../db/store';
import type { Redactor } from '../events/log';
import type { GitMirror, MirrorRepo } from '../git/mirror';
import type { GitHubClient } from '../github/github';
import type { RunnerPool } from '../runner/pool';

export interface StepResult {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
  checkFailed?: boolean;
  specVersion?: number;
  mermaidErrors?: number;
  /** Spec step: the number of open questions. null: the questions file is missing or not correct. */
  openQuestions?: number | null;
  /** Triage step: the route of the PR round. */
  prRoute?: PrRoute;
  /** Plan step: the number of stories. A split check with one story saves no plan version. */
  planStories?: number;
}

/**
 * "pr_feedback": a new version of the approved spec for a PR review with "spec" remarks.
 * "replan": a new plan version of an epic that started. The reason of the person is the instruction.
 * "split": the plan step of a task with epic.autoSplit. One story: the task stays a task.
 */
export type SpecMode = 'new' | 'revise' | 'problem' | 'pr_feedback' | 'replan' | 'split';

export interface StepInput {
  taskId: number;
  step: PipelineStep;
  round: number;
  /** 0 before the first "Request changes" review of the PR. */
  prRound?: number;
  /** Code step: the first run of a PR round gets the review. */
  prReview?: boolean;
  findings: Finding[];
  specMode?: SpecMode;
  /** Code step after "Continue", or after a merge conflict of a story. Plan step: the reason of a new plan. */
  instruction?: string | null;
  check?: PipelineCheck | null;
}

export interface Deps {
  config: Config;
  store: Store;
  github: GitHubClient;
  mirror: GitMirror;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
}

export type { Task } from '../db/store';
export type CheckResult = { passed: boolean; findings: Finding[] };

export const branchFor = (issueNumber: number) => `factory/${issueNumber}`;

/** Not factory/epic-<issue>/<key>: Git cannot keep a branch and a folder with the same name. */
export const branchOf = (task: Pick<Task, 'issueNumber' | 'storyKey'>) =>
  task.storyKey ? `factory/${task.issueNumber}-${task.storyKey}` : branchFor(task.issueNumber);

export const epicBranchFor = (issueNumber: number) => `factory/epic-${issueNumber}`;

/**
 * The branch that a task starts from and that its PR goes to. For a story it is the epic branch, not the default
 * branch. The container sees it as origin/<base>, so the scripts and the prompts need no change.
 */
export async function baseOf(
  mirror: GitMirror,
  m: MirrorRepo,
  task: Pick<Task, 'baseBranch'>,
): Promise<{ baseBranch: string; baseSha: string; defaultBranch: string }> {
  const { defaultBranch, baseSha } = await mirror.fetch(m);
  if (!task.baseBranch) return { baseBranch: defaultBranch, baseSha, defaultBranch };
  const sha = await mirror.fetchBranch(m, task.baseBranch);
  if (!sha) throw ApplicationFailure.nonRetryable(`The base branch ${task.baseBranch} of ${m.repo} does not exist.`);
  return { baseBranch: task.baseBranch, baseSha: sha, defaultBranch };
}

export const dec = new TextDecoder();
export const enc = new TextEncoder();

export const taskUrl = (config: Config, taskId: number) => `${config.publicUrl.replace(/\/$/, '')}/tasks/${taskId}`;

export function repoOf(config: Config, repo: string) {
  const r = config.repositories.find((x) => x.repo === repo);
  if (!r) throw ApplicationFailure.nonRetryable(`The repository ${repo} is not in factory.yaml.`);
  return r;
}

export async function requireTask(store: Store, taskId: number): Promise<Task> {
  const task = await store.getTask(taskId);
  if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
  return task;
}
