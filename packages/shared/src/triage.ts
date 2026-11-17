/**
 * The kind of one remark of a PR review: a review text or a thread.
 * "no_change": a question or a remark that needs only an answer.
 */
export const TRIAGE_KINDS = ['code', 'test', 'spec', 'no_change'] as const;
export type TriageKind = (typeof TRIAGE_KINDS)[number];

/**
 * What a PR round does after the triage.
 * "spec": a new spec version, then the code. "code": a fix round in the code. "reply": only answers in the PR, no push.
 */
export const PR_ROUTES = ['spec', 'code', 'reply'] as const;
export type PrRoute = (typeof PR_ROUTES)[number];

/** The reviewer sets the route with a line "factory: spec" or "factory: code" in the text of the review. */
export type PrRouteOverride = 'spec' | 'code';

const OVERRIDE_LINE = /^\s*factory:\s*(spec|code)\s*$/im;

/** With two reviews in one round, "spec" wins: it is the safer route. */
export function routeOverride(reviewBodies: string[]): PrRouteOverride | null {
  const found = reviewBodies.map((b) => OVERRIDE_LINE.exec(b)?.[1]?.toLowerCase() ?? null);
  if (found.includes('spec')) return 'spec';
  if (found.includes('code')) return 'code';
  return null;
}

/**
 * - "code" override: a fix round in the code, also for "spec" remarks and when all remarks are "no_change".
 * - No remarks: a fix round in the code, as before the triage.
 */
export function prRoute(kinds: TriageKind[], override: PrRouteOverride | null): PrRoute {
  if (override) return override;
  if (kinds.includes('spec')) return 'spec';
  if (kinds.length > 0 && kinds.every((k) => k === 'no_change')) return 'reply';
  return 'code';
}
