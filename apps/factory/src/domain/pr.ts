import { shortSha, type TriageKind } from '@ai-factory/shared';

import { leadIsMain, type Task } from './task';

export const UNKNOWN_AUTHOR = 'unknown';

interface TriageMark {
  kind?: TriageKind;
  reason?: string;
}

export interface PrReviewInput {
  reviews: ({ id: number; author: string; body: string; repo?: string } & TriageMark)[];
  comments: ({
    id: number;
    repo?: string;
    path: string | null;
    line: number | null;
    author: string;
    body: string;
    earlier: boolean;
  } & TriageMark)[];
  sync?: PrRoundSync;
}

export interface PrRoundSync {
  result: 'merged' | 'no_new_commits' | 'conflict';
  note: string;
  check: 'passed' | 'failed' | 'none';
  repos: { repo: string; baseBranch: string; files: string[] }[];
}

export interface PrTestCase {
  id: number;
  path: string | null;
  line: number | null;
  remark: string;
  reason: string;
}

export interface TriageResult {
  reviews: { id: number; kind: TriageKind; reason: string; reply: string | null }[];
  threads: { id: number; kind: TriageKind; reason: string; reply: string | null }[];
}

export interface PrTarget {
  prRepo: string | null;
  prNumber: number | null;
}

interface PrRef {
  prRepo?: string;
  prNumber?: number;
}

export interface NewPrRound {
  reviews: (PrReviewInput['reviews'][number] & { url: string | null; submittedAt: Date | null } & PrRef)[];
  comments: (PrReviewInput['comments'][number] & { reviewId: number | null } & PrRef)[];
}

export function prTestCases(input: PrReviewInput): PrTestCase[] {
  return [...input.reviews.map((r) => ({ ...r, path: null, line: null })), ...input.comments].flatMap((x) =>
    x.kind === 'test' ? [{ id: x.id, path: x.path, line: x.line, remark: x.body, reason: x.reason ?? '' }] : [],
  );
}

export type PrEvent =
  | { kind: 'merged' }
  | { kind: 'closed' }
  | { kind: 'reopened' }
  | { kind: 'review'; reviewIds: number[] }
  | { kind: 'checks'; headSha: string; result: 'passed' | 'failed' | 'pending' | 'none'; names: string[] };

export type PushDecision =
  { action: 'overwrite' } | { action: 'lease'; lease: string } | { action: 'conflict'; conflict: string };

export function pushDecision(push: {
  repo: string;
  branch: string;
  overwrite: boolean;
  pushed: string | null;
  remote: string | null;
  taken: string | null;
}): PushDecision {
  const { repo, branch, overwrite, pushed, remote, taken } = push;
  if (overwrite) return { action: 'overwrite' };
  if (pushed !== null && remote !== null && (taken === 'foreign' || taken === 'conflict')) {
    return {
      action: 'conflict',
      conflict: `${repo}: ${branch} is at ${shortSha(remote)}, the last push of the factory is ${shortSha(pushed)}`,
    };
  }
  return { action: 'lease', lease: remote ?? '' };
}

export function orderPullRequests<T extends { key: string | null; commits: readonly unknown[] }>(
  targets: T[],
): { lead: T; others: T[]; mainCloses: boolean } | null {
  const changed = targets.filter((t) => t.commits.length);
  const main = changed.find((t) => t.key === null);
  const lead = main ?? changed[0];
  if (!lead) return null;
  return { lead, others: changed.filter((t) => t !== lead), mainCloses: main !== undefined };
}

interface MergedBase {
  repo: string;
  baseBranch: string;
  baseSha: string;
  conflictFiles: string[];
}

function conflictRoundText(r: MergedBase): string {
  const files = r.conflictFiles.length
    ? `The factory resolved the conflicts in: ${r.conflictFiles.map((f) => `\`${f}\``).join(', ')}.`
    : 'The merge had no conflicts.';
  return (
    `AI Factory merged \`${r.baseBranch}\` at ${shortSha(r.baseSha)} into the task branch to resolve the conflict ` +
    `of this PR. ${files}`
  );
}

export function conflictRoundComments(o: {
  task: Pick<Task, 'repo' | 'prRepo' | 'prNumber'>;
  withNames: string[];
  withPrs: { repo: string; prNumber: number | null }[];
  synced: MergedBase[];
}): { repo: string; pr: number | null; body: string }[] {
  const prOf = (repo: string): number | null => {
    if (repo === o.task.repo) return leadIsMain(o.task) ? o.task.prNumber : null;
    if (!o.withNames.includes(repo)) return null;
    return o.withPrs.find((x) => x.repo === repo)?.prNumber ?? null;
  };
  return o.synced.map((r) => ({ repo: r.repo, pr: prOf(r.repo), body: conflictRoundText(r) }));
}
