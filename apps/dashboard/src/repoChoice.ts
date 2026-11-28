import type { SpecVersionDto, TaskDetailDto, WithChoiceDto } from '@ai-factory/shared';

export interface RepoRow {
  path: string;
  repo: string;
  checked: boolean;
  locked: boolean;
}

export const showsRepoChoice = (task: Pick<TaskDetailDto, 'withSelection' | 'withChoices' | 'kind'>): boolean =>
  task.withSelection === 'spec' && task.kind !== 'epic' && task.withChoices.length > 0;

export const isLockedChoice = (c: WithChoiceDto): boolean => c.always || c.hasBranch;

export function repoRows(
  choices: WithChoiceDto[],
  version: Pick<SpecVersionDto, 'repos'> | null,
  edited: string[] | null,
): RepoRow[] {
  const chosen = edited ?? version?.repos ?? null;
  return choices.map((c) => {
    const locked = isLockedChoice(c);
    return { path: c.path, repo: c.repo, locked, checked: locked || chosen === null || chosen.includes(c.path) };
  });
}

export const checkedPaths = (rows: RepoRow[]): string[] => rows.filter((r) => r.checked).map((r) => r.path);

export function toggleRepo(rows: RepoRow[], path: string): string[] {
  return rows.filter((r) => (r.path === path ? !r.checked : r.checked)).map((r) => r.path);
}
