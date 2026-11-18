import type { Config } from '../config';

export type User = { providerId: string; sub: string; name: string; email: string | null; roles: string[] };

// The config refuses the provider id "none", so a real user cannot have this providerId.
export const NONE_USER: User = { providerId: 'none', sub: 'none', name: 'you', email: null, roles: [] };

export type Action = 'view' | 'approve' | 'admin';

export function authMode(config: Pick<Config, 'authProviders'>): 'none' | 'oidc' {
  return config.authProviders.length === 0 ? 'none' : 'oidc';
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function rolesAt(claims: unknown, place: string | string[]): string[] {
  // A string place is one key, never split at dots: "https://ai-factory/roles".
  let value: unknown = claims;
  for (const key of typeof place === 'string' ? [place] : place) {
    if (!isObject(value) || !Object.hasOwn(value, key)) return [];
    value = value[key];
  }
  if (typeof value === 'string') return value ? [value] : [];
  return Array.isArray(value) ? value.filter((r): r is string => typeof r === 'string' && r !== '') : [];
}

export function rolesFrom(claims: unknown, rolesClaims: (string | string[])[]): string[] {
  return [...new Set(rolesClaims.flatMap((place) => rolesAt(claims, place)))];
}

export function can(
  user: User,
  action: Action,
  repo: string | null,
  config: Pick<Config, 'admins' | 'repositories'>,
): boolean {
  if (user === NONE_USER || user.providerId === NONE_USER.providerId) return true;
  const has = (roles: string[]) => user.roles.some((r) => roles.includes(r));
  if (has(config.admins)) return true;
  if (action === 'admin' || repo === null) return false;
  const access = config.repositories.find((r) => r.repo === repo)?.access;
  if (!access) return false;
  return action === 'approve' ? has(access.approvers) : has(access.viewers) || has(access.approvers);
}
