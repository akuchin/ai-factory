import type { TriageKind } from '@ai-factory/shared';

/** The kind and the reason are there only after the triage. */
interface TriageMark {
  kind?: TriageKind;
  reason?: string;
}

/** The input of the triage, of the spec run for the PR review, and of the first code run of a PR round. */
export interface PrReviewInput {
  reviews: ({ id: number; author: string; body: string } & TriageMark)[];
  comments: ({
    id: number;
    path: string | null;
    line: number | null;
    author: string;
    body: string;
    earlier: boolean;
  } & TriageMark)[];
  /** Only for a PR round with a sync before the triage. */
  sync?: PrRoundSync;
}

/** `files`: the conflict files. */
export interface PrRoundSync {
  result: 'merged' | 'no_new_commits' | 'conflict';
  note: string;
  check: 'passed' | 'failed' | 'none';
  repos: { repo: string; baseBranch: string; files: string[] }[];
}

/** A review text or a thread of the kind "test". The QA step of the PR round needs a test for it. */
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

export interface NewPrRound {
  reviews: (PrReviewInput['reviews'][number] & { url: string | null; submittedAt: Date | null })[];
  /** reviewId is null for a thread with no known review. */
  comments: (PrReviewInput['comments'][number] & { reviewId: number | null })[];
}
