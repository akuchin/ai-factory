import { ApplicationFailure } from '@temporalio/common';
import {
  type Finding,
  type Pipeline,
  type PipelineCheck,
  type PrRoute,
  type ResolvedStep,
  type RunOutcome,
  resolvePipeline,
} from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import { type Config, pipelineLayers } from '../config';
import type { Store } from '../db/store';
import { mergePipeline, specPathFor } from '../pipeline/load';
import type { Task } from '../domain/task';
import type { Redactor } from '../events/log';
import type { GitMirror } from '../git/git-mirror';
import type { MirrorRepo } from '../git/mirror';
import type { GitHubClient } from '../github/client';
import type { PullRequestSource } from '../github/pr-source';
import type { RunnerPool } from '../runner/pool';
import type { Translator } from '../translation/types';

interface StepResultBase {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
}

export interface SpecStepResult extends StepResultBase {
  specVersion?: number;
  mermaidErrors?: number;
  openQuestions?: number | null;
}

export interface PlanStepResult extends SpecStepResult {
  planStories?: number;
}

export interface CodeStepResult extends StepResultBase {
  checkFailed?: boolean;
  noCommits?: boolean;
}

export interface TriageStepResult extends StepResultBase {
  prRoute?: PrRoute;
}

type CheckStepResult = StepResultBase;

export type StepResult = SpecStepResult | PlanStepResult | CodeStepResult | TriageStepResult | CheckStepResult;

export type SpecMode = 'new' | 'revise' | 'problem' | 'pr_feedback' | 'replan' | 'split';

export interface BaseStepInput {
  taskId: number;
  step: ResolvedStep;
  round: number;
  prRound?: number;
  findings: Finding[];
}

export interface SpecStepInput extends BaseStepInput {
  specMode?: SpecMode;
}

export interface PlanStepInput extends SpecStepInput {
  instruction?: string;
}

export interface CodeStepInput extends BaseStepInput {
  instruction?: string | null;
  check?: PipelineCheck | null;
  prReview?: boolean;
  mergeBase?: boolean;
}

export type StepInput = SpecStepInput | PlanStepInput | CodeStepInput | BaseStepInput;

export interface Deps {
  config: Config;
  store: Store;
  github: GitHubClient;
  pullRequests: PullRequestSource;
  mirror: GitMirror;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
  translator: Translator | null;
}

export type CheckResult = { passed: boolean; findings: Finding[] };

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

export function taskSettings(deps: Pick<Deps, 'config' | 'github'>, task: Task) {
  const repo = repoOf(deps.config, task.repo);
  return {
    github: typeof task.githubWrite === 'boolean' ? deps.github.withWrite(task.githubWrite) : deps.github,
    gitAuthor: task.gitAuthor ?? repo.gitAuthor ?? deps.config.gitAuthor,
  };
}

export const forTask = (deps: Deps, task: Task): Deps => ({ ...deps, github: taskSettings(deps, task).github });

export async function requireTask(store: Store, taskId: number): Promise<Task> {
  const task = await store.getTask(taskId);
  if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
  return task;
}

export function commitsSpec(task: Pick<Task, 'kind'>, pipeline: Pipeline | null): boolean {
  return task.kind !== 'story' || !pipeline || resolvePipeline(pipeline).epic.commitStorySpecs;
}

export function taskSpecPath(
  config: Config,
  task: Pick<Task, 'repo' | 'issueNumber' | 'title'>,
  saved: { specPath: string } | null | undefined,
  prefix = '',
): string {
  const template = saved?.specPath ?? mergePipeline(pipelineLayers(config, repoOf(config, task.repo))).specPath;
  return specPathFor(template, task.issueNumber, task.title, prefix);
}

export const storedCheck = (stored: Pipeline | null, check: PipelineCheck | null): PipelineCheck | null =>
  check && stored ? stored.check : check;
