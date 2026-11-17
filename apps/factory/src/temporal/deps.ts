import { ApplicationFailure } from '@temporalio/common';
import type { Finding, PipelineCheck, PipelineStep, PrRoute, RunOutcome } from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import type { Config } from '../config';
import type { Store, Task } from '../db/store';
import type { Redactor } from '../events/log';
import type { GitMirror } from '../git/mirror';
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
}

/** "pr_feedback": a new version of the approved spec for a PR review with "spec" remarks. */
export type SpecMode = 'new' | 'revise' | 'problem' | 'pr_feedback';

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
  /** Code step after "Continue". */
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
