import { TRIAGE_KINDS, type TriageKind } from '@ai-factory/shared';
import { type PrTarget, UNKNOWN_AUTHOR } from './pr';

export interface PrAddress {
  repo: string;
  number: number;
}

interface AnsweredReview {
  prRound: number;
  author: string;
  body: string;
  kind: TriageKind | null;
  reply: string | null;
  comments: { kind: TriageKind | null }[];
}

export const prKey = (pr: PrAddress) => `${pr.repo}#${pr.number}`;

export const prOfRemark = (lead: PrAddress, remark: PrTarget): PrAddress =>
  remark.prRepo === null || remark.prNumber === null ? lead : { repo: remark.prRepo, number: remark.prNumber };

export function reviewAnswers(input: {
  lead: PrAddress;
  prRound: number;
  reviews: AnsweredReview[];
  reviewers: ({ author: string } & PrTarget)[];
}): {
  prs: (PrAddress & { reviewers: string[] })[];
  reviewers: string[];
  counts: Record<TriageKind, number>;
  answers: { question: string; answer: string }[];
} {
  const byPr = new Map<string, { pr: PrAddress; authors: Set<string> }>();
  for (const r of input.reviewers) {
    if (r.author === UNKNOWN_AUTHOR) continue;
    const pr = prOfRemark(input.lead, r);
    const entry = byPr.get(prKey(pr)) ?? { pr, authors: new Set<string>() };
    byPr.set(prKey(pr), entry);
    entry.authors.add(r.author);
  }
  const leadKey = prKey(input.lead);
  const others = [...byPr].filter(([key]) => key !== leadKey).map(([, entry]) => entry);
  const lead = { pr: input.lead, authors: byPr.get(leadKey)?.authors ?? new Set<string>() };
  const round = input.reviews.filter((r) => r.prRound === input.prRound);
  const kinds = [...round, ...round.flatMap((r) => r.comments)].flatMap((x) => (x.kind ? [x.kind] : []));
  return {
    prs: [lead, ...others].map(({ pr, authors }) => ({ ...pr, reviewers: [...authors] })),
    reviewers: [...new Set([...byPr.values()].flatMap((entry) => [...entry.authors]))],
    counts: Object.fromEntries(TRIAGE_KINDS.map((k) => [k, kinds.filter((x) => x === k).length])) as Record<
      TriageKind,
      number
    >,
    answers: round.flatMap((r) =>
      r.author !== UNKNOWN_AUTHOR && r.kind === 'no_change' && r.reply?.trim()
        ? [{ question: r.body, answer: r.reply }]
        : [],
    ),
  };
}
