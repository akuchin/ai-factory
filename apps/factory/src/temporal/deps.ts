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
import type { RepoSettings } from '../github/github';
import type { Store } from '../db/store';
import { mergePipeline, specPathFor } from '../pipeline/load';
import type { Task } from '../domain/task';
import type { Redactor } from '../events/log';
import type { RunLogStore } from '../events/run-log-store';
import type { GitMirror } from '../git/git-mirror';
import type { MirrorRepo } from '../git/mirror';
import type { CodeHost } from '../github/code-host';
import type { Tracker } from '../tracker/tracker';
import type { PullRequestSource } from '../github/pr-source';
import type { RunnerPool } from '../runner/pool';
import type { RepoTranslators } from '../translation/select';

interface StepResultBase {
  step: string;
  outcome: RunOutcome;
  summary: string;
  findings: Finding[];
  error?: string;
  neededRepos?: string[];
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
  tips?: Record<string, string>;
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
  scriptsNote?: string | null;
}

export type StepInput = SpecStepInput | PlanStepInput | CodeStepInput | BaseStepInput;

export interface Deps {
  config: Config;
  store: Store;
  tracker: Tracker;
  codeHost: CodeHost;
  pullRequests: PullRequestSource;
  mirror: GitMirror;
  pool: RunnerPool;
  agents: Record<string, Agent>;
  redactor: Redactor;
  runLogs: RunLogStore;
  translators: RepoTranslators | null;
}

export type CheckResult = { passed: boolean; findings: Finding[] };

export interface BaseInfo {
  baseBranch: string;
  baseSha: string;
  defaultBranch: string;
}

export const targetBranchOf = (m: MirrorRepo, task: Pick<Task, 'targetBranch' | 'repo'>): string | null =>
  m.repo === task.repo ? task.targetBranch : (m.branch ?? null);

export async function baseOf(
  mirror: GitMirror,
  m: MirrorRepo,
  task: Pick<Task, 'baseBranch' | 'targetBranch' | 'repo'>,
): Promise<BaseInfo> {
  const { defaultBranch, baseSha } = await mirror.fetch(m);
  const wanted = task.baseBranch ?? targetBranchOf(m, task);
  if (!wanted) return { baseBranch: defaultBranch, baseSha, defaultBranch };
  const sha = await mirror.fetchBranch(m, wanted);
  if (!sha) throw ApplicationFailure.nonRetryable(`The branch ${wanted} of ${m.repo} does not exist.`);
  return { baseBranch: wanted, baseSha: sha, defaultBranch };
}

export const dec = new TextDecoder();
export const enc = new TextEncoder();

export const taskUrl = (config: Config, taskId: number) => `${config.publicUrl.replace(/\/$/, '')}/tasks/${taskId}`;

export function repoOf(config: Config, repo: string) {
  const r = config.repositories.find((x) => x.repo === repo);
  if (!r) throw ApplicationFailure.nonRetryable(`The repository ${repo} is not in factory.yaml.`);
  return r;
}

export function leadSettings(main: ReturnType<typeof repoOf>, prRepo: string | null): RepoSettings {
  if (prRepo === null || prRepo === main.repo) return main;
  const w = main.with.find((x) => x.repo === prRepo);
  return { repo: prRepo, auth: w?.auth ?? main.auth, label: main.label, authors: main.authors, branch: w?.branch };
}

export const leadIsMain = (task: Pick<Task, 'repo' | 'prRepo'>): boolean =>
  task.prRepo === null || task.prRepo === task.repo;

export const leadRepoOf = (config: Config, task: Pick<Task, 'repo' | 'prRepo'>): RepoSettings =>
  leadSettings(repoOf(config, task.repo), task.prRepo);

export const taskTracker = (tracker: Tracker, task: Task): Tracker =>
  typeof task.githubWrite === 'boolean' ? tracker.withWrite(task.githubWrite) : tracker;

export function taskSettings(deps: Pick<Deps, 'config' | 'tracker' | 'codeHost'>, task: Task) {
  const repo = repoOf(deps.config, task.repo);
  const write = task.githubWrite;
  return {
    tracker: taskTracker(deps.tracker, task),
    codeHost: typeof write === 'boolean' ? deps.codeHost.withWrite(write) : deps.codeHost,
    gitAuthor: task.gitAuthor ?? repo.gitAuthor ?? deps.config.gitAuthor,
  };
}

export function forTask(deps: Deps, task: Task): Deps {
  const { tracker, codeHost } = taskSettings(deps, task);
  return { ...deps, tracker, codeHost };
}

export async function requireTask(store: Store, taskId: number): Promise<Task> {
  const task = await store.getTask(taskId);
  if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
  return task;
}

export function commitsSpec(task: Pick<Task, 'kind'>, pipeline: Pipeline | null): boolean {
  if (!pipeline) return true;
  const resolved = resolvePipeline(pipeline);
  return resolved.commitSpec && (task.kind !== 'story' || resolved.epic.commitStorySpecs);
}

export function taskSpecPath(
  config: Config,
  task: Pick<Task, 'repo' | 'issueKey' | 'title'>,
  saved: { specPath: string } | null | undefined,
  prefix = '',
): string {
  const template = saved?.specPath ?? mergePipeline(pipelineLayers(config, repoOf(config, task.repo))).specPath;
  return specPathFor(template, task.issueKey, task.title, prefix);
}

export const storedCheck = (stored: Pipeline | null, check: PipelineCheck | null): PipelineCheck | null =>
  check && stored ? stored.check : check;
