import type { RepositoryDto } from '@ai-factory/shared';

export function splitRepos(repos: string[], options: Pick<RepositoryDto, 'repo'>[]) {
  const known = new Set(options.map((option) => option.repo));
  return {
    available: repos.filter((repo) => known.has(repo)),
    unavailable: repos.filter((repo) => !known.has(repo)),
  };
}
