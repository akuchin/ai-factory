import type { TriageKind } from '@ai-factory/shared';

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
