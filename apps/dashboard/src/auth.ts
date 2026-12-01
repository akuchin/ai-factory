import type { MeDto } from '@ai-factory/shared';

interface LoginProvider {
  id: string;
  name: string;
}

export function loginTarget(providers: LoginProvider[], returnTo: string): string | null {
  const q = encodeURIComponent(returnTo);
  if (providers.length === 0) return null;
  const [only] = providers;
  if (only && providers.length === 1) return `/api/auth/login/${encodeURIComponent(only.id)}?returnTo=${q}`;
  return `/login?returnTo=${q}`;
}

export function safePath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (value === '/api' || value.startsWith('/api/')) return '/';
  return value;
}

const currentPath = () => location.pathname + location.search;

let redirecting: Promise<void> | null = null;

export function goToLogin(): Promise<void> {
  if (location.pathname === '/login') return Promise.resolve();
  if (redirecting) return redirecting.catch(() => {});
  const run = (async () => {
    try {
      // why: Plain fetch, not request(): a 401 here must not start another redirect.
      const res = await fetch('/api/auth/providers');
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const target = loginTarget((await res.json()) as LoginProvider[], currentPath());
      if (!target) throw new Error('Log in first. The factory has no login provider.');
      location.assign(target);
    } catch (e) {
      redirecting = null;
      throw e;
    }
  })();
  redirecting = run;
  return run;
}

export const canApprove = (me: MeDto | null, repo: string): boolean =>
  me !== null && (me.mode === 'none' || me.repos[repo] === 'approver');

export const isAdmin = (me: MeDto | null): boolean => me?.admin === true;

export const canRemoveComment = (me: MeDto | null, repo: string, mine: boolean): boolean =>
  me !== null && (canApprove(me, repo) || mine);

export const usesApiTokens = (me: MeDto | null): boolean => me?.mode === 'oidc';
