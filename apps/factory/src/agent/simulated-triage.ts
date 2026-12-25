import type { TriageKind } from '@ai-factory/shared';
import type { PrRoundSync, TriageResult } from '../domain/pr';
import type { AgentInput } from './types';
import { noFindings, type SimulatedRole } from './simulated-role';

export const simulatedTriageRole: SimulatedRole = {
  keepsNotes: true,
  actions: () => [
    { kind: 'think', text: 'I read the PR review and the spec.' },
    { kind: 'tool', name: 'Read', input: 'in/pr-review.json', output: 'review and threads' },
    { kind: 'think', text: 'I give each remark a kind.' },
  ],
  findings: noFindings,
  summary: (input) =>
    `Classified ${(input.prReview?.comments.length ?? 0) + (input.prReview?.reviews.length ?? 0)} remarks of the PR review.`,
  outputs: (input) => {
    const triage = triageOf(input);
    return { files: { 'out/triage.json': JSON.stringify(triage, null, 2) }, result: { triage } };
  },
};

function simulatedKind(text: string, sync: PrRoundSync | undefined): TriageKind {
  if (sync && /conflict/i.test(text)) return sync.result === 'conflict' ? 'code' : 'no_change';
  if (/\?\s*$|question/i.test(text)) return 'no_change';
  if (/approach/i.test(text)) return 'spec';
  if (/\btest/i.test(text)) return 'test';
  return 'code';
}

const SIMULATED_ANSWER = 'No change: the check stops a parse of an empty file.';

function triageOf(input: AgentInput): TriageResult {
  const review = input.prReview ?? { reviews: [], comments: [] };
  return {
    reviews: review.reviews
      .filter((r) => r.body.trim())
      .map((r) => {
        const kind = simulatedKind(r.body, review.sync);
        return { id: r.id, kind, reason: 'Simulated triage.', reply: kind === 'no_change' ? SIMULATED_ANSWER : null };
      }),
    threads: review.comments.map((c) => {
      const kind = simulatedKind(c.body, review.sync);
      return {
        id: c.id,
        kind,
        reason: 'Simulated triage.',
        reply: kind === 'no_change' ? SIMULATED_ANSWER : null,
      };
    }),
  };
}
