export const TRIAGE_KINDS = ['code', 'test', 'spec', 'no_change'] as const;
export type TriageKind = (typeof TRIAGE_KINDS)[number];

const PR_ROUTES = ['spec', 'code', 'reply'] as const;
export type PrRoute = (typeof PR_ROUTES)[number];

export type PrRouteOverride = 'spec' | 'code';

const OVERRIDE_LINE = /^\s*factory:\s*(spec|code)\s*$/im;

export function routeOverride(reviewBodies: string[]): PrRouteOverride | null {
  const found = reviewBodies.map((b) => OVERRIDE_LINE.exec(b)?.[1]?.toLowerCase() ?? null);
  if (found.includes('spec')) return 'spec';
  if (found.includes('code')) return 'code';
  return null;
}

export function prRoute(kinds: TriageKind[], override: PrRouteOverride | null): PrRoute {
  if (override) return override;
  if (kinds.includes('spec')) return 'spec';
  if (kinds.length > 0 && kinds.every((k) => k === 'no_change')) return 'reply';
  return 'code';
}
