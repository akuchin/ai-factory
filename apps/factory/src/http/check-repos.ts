import type { Config } from '../config';
import { type User, can } from './access';

export function checkRepos(user: User, repos: string[], config: Config): { repos: string[] } | { error: string } {
  const unique = [...new Set(repos)];
  const bad = unique.find((r) => !config.repositories.some((c) => c.repo === r) || !can(user, 'view', r, config));
  return bad === undefined ? { repos: unique } : { error: `You cannot select the repository ${bad}.` };
}
