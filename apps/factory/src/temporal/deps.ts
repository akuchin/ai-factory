import { findRepo } from '../config/select';
import { ApplicationFailure } from '@temporalio/common';
import type { Finding } from '@ai-factory/shared';
import type { Agent } from '../agent/types';
import { type Config, pipelineLayers } from '../config';
import type { RepoSettings } from '../config/repo-settings';
import { leadSettings, targetBranchOf } from '../task-repo';
import { taskTracker, type Tracker } from '../tracker/tracker';
import type { Store } from '../db/store';
import { mergePipeline, specPathFor } from '../pipeline/load';
import type { Task } from '../domain/task';
import type { Redactor } from '../events/log';
import type { RunLogArchive } from '../events/run-log-archive';
import type { ObjectStore } from '../storage/object-store';
import type { GitMirror, MirrorRepo } from '../git/git-mirror';
import type { CodeHost } from '../code-host/code-host';
import type { PullRequestSource } from '../code-host/pull-request-source';
import type { RunnerPool } from '../runner/pool';
import type { RepoTranslators } from '../translation/select';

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
  objects: ObjectStore;
  archive?: RunLogArchive;
  translators: RepoTranslators | null;
}

export type CheckResult = { passed: boolean; findings: Finding[] };

export interface BaseInfo {
  baseBranch: string;
  baseSha: string;
  defaultBranch: string;
}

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

export function repoOf(config: Config, repo: string) {
  const r = findRepo(config, repo);
  if (!r) throw ApplicationFailure.nonRetryable(`The repository ${repo} is not in factory.yaml.`);
  return r;
}

export const leadRepoOf = (config: Config, task: Pick<Task, 'repo' | 'prRepo'>): RepoSettings =>
  leadSettings(repoOf(config, task.repo), task.prRepo);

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

export async function requireTask(store: { tasks: Pick<Store['tasks'], 'getTask'> }, taskId: number): Promise<Task> {
  const task = await store.tasks.getTask(taskId);
  if (!task) throw ApplicationFailure.nonRetryable(`Task ${taskId} does not exist.`);
  return task;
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
