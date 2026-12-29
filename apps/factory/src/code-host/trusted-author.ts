import type { AuthorsMode } from '../config';

export const TRUSTED_ASSOCIATIONS: readonly string[] = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export function trustedAuthor(authors: AuthorsMode, association: string, userType: string | undefined): boolean {
  if (authors === 'any') return true;
  // why: a GitHub App writes as a Bot only on a repository where an admin installed it, so a Bot is not a stranger.
  return TRUSTED_ASSOCIATIONS.includes(association) || userType === 'Bot';
}
