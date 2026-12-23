import { type Pipeline, type PipelineCheck, resolvePipeline } from '@ai-factory/shared';
import type { Config, RepoConfig } from './config';
import type { RepoRef, RepoSettings } from './config/repo-settings';
import type { Task } from './domain/task';
import type { OtherPr } from './github/pr-source';

export const taskUrl = (config: Config, taskId: number) => `${config.publicUrl.replace(/\/$/, '')}/tasks/${taskId}`;

export const targetBranchOf = (m: RepoRef, task: Pick<Task, 'targetBranch' | 'repo'>): string | null =>
  m.repo === task.repo ? task.targetBranch : (m.branch ?? null);

export function leadSettings(main: RepoConfig, prRepo: string | null): RepoSettings {
  if (prRepo === null || prRepo === main.repo) return main;
  const w = main.with.find((x) => x.repo === prRepo);
  return { repo: prRepo, auth: w?.auth ?? main.auth, label: main.label, authors: main.authors, branch: w?.branch };
}

export const leadIsMain = (task: Pick<Task, 'repo' | 'prRepo'>): boolean =>
  task.prRepo === null || task.prRepo === task.repo;

export function commitsSpec(task: Pick<Task, 'kind'>, pipeline: Pipeline | null): boolean {
  if (!pipeline) return true;
  const resolved = resolvePipeline(pipeline);
  return resolved.commitSpec && (task.kind !== 'story' || resolved.epic.commitStorySpecs);
}

export const storedCheck = (stored: Pipeline | null, check: PipelineCheck | null): PipelineCheck | null =>
  check && stored ? stored.check : check;

export function prTargets(
  main: RepoConfig,
  prRepo: string | null,
  prs: { repo: string; number: number }[],
): { lead: RepoSettings; others: OtherPr[] } {
  const lead = leadSettings(main, prRepo);
  const others = prs
    .filter((p) => p.repo !== lead.repo)
    .map((p) => ({ repo: leadSettings(main, p.repo), number: p.number }));
  return { lead, others };
}

export const ignoredChecks = (stored: Pipeline | null): string[] =>
  stored ? resolvePipeline(stored).prChecksIgnore : [];
