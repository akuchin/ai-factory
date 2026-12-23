import type { RunOutcome } from '@ai-factory/shared';
import type { AgentRole } from './types';
import { MAX_SUMMARY } from './text';

export interface DeclaredResult {
  outcome: Exclude<RunOutcome, 'cancelled'>;
  summary: string;
  error?: string;
}

export interface OutcomeInput {
  role: AgentRole;
  declared: DeclaredResult | null;
  lastAnswer: string;
  branchHasCommits: boolean;
  problemText: string | null;
  notes: Uint8Array | null;
}

interface Outcome {
  outcome: RunOutcome;
  summary: string;
  error: string | undefined;
  checkpoint: Uint8Array | null;
  problem: string | undefined;
}

export function decideOutcome(i: OutcomeInput): Outcome {
  const { role, declared } = i;
  let outcome: RunOutcome = declared?.outcome ?? 'succeeded';
  let error = declared?.error;
  if (role === 'code' && outcome === 'succeeded' && !i.branchHasCommits) {
    outcome = 'failed';
    error = 'The agent made no commits.';
  }
  const errorOrSummary = error ?? declared?.summary;
  const keepsNotes =
    (role === 'spec' || role === 'code' || role === 'plan') && (outcome === 'succeeded' || outcome === 'blocked');
  return {
    outcome,
    summary: declared?.summary || i.lastAnswer.slice(0, MAX_SUMMARY) || `${role} finished.`,
    error: outcome === 'succeeded' ? undefined : (errorOrSummary ?? 'The agent did not finish the work.'),
    checkpoint: keepsNotes ? i.notes : null,
    problem: outcome === 'blocked' ? (i.problemText ?? errorOrSummary ?? 'The agent gave no report.') : undefined,
  };
}
