import { describe, expect, it } from 'vitest';
import { type OutcomeInput, decideOutcome } from '../src/agent/outcome';

const base: OutcomeInput = {
  role: 'code',
  declared: null,
  lastAnswer: 'Done.',
  branchHasCommits: true,
  problemText: null,
  notes: null,
};
const notes = new Uint8Array([1, 2]);

describe('decideOutcome', () => {
  it('succeeds with no declared result and uses the last answer as summary', () => {
    const r = decideOutcome(base);
    expect(r).toMatchObject({
      outcome: 'succeeded',
      summary: 'Done.',
      error: undefined,
      problem: undefined,
    });
  });

  it('cuts the last answer to 300 characters', () => {
    expect(decideOutcome({ ...base, lastAnswer: 'x'.repeat(400) }).summary).toHaveLength(300);
  });

  it('uses "<role> finished." when the last answer is empty', () => {
    expect(decideOutcome({ ...base, role: 'review', lastAnswer: '' }).summary).toBe('review finished.');
  });

  it('T8: a needs_repos code run keeps no notes and does not fail for missing commits', () => {
    const r = decideOutcome({
      ...base,
      branchHasCommits: false,
      notes,
      declared: { outcome: 'needs_repos', summary: 'Needs more.' },
    });
    expect(r).toMatchObject({ outcome: 'needs_repos', checkpoint: null });
  });

  it('fails a code run with no commits', () => {
    const r = decideOutcome({ ...base, branchHasCommits: false });
    expect(r).toMatchObject({
      outcome: 'failed',
      error: 'The agent made no commits.',
    });
  });

  it('keeps a code run with commits before the run as succeeded', () => {
    expect(decideOutcome({ ...base, branchHasCommits: true }).outcome).toBe('succeeded');
  });

  it('does not need commits for other roles', () => {
    expect(decideOutcome({ ...base, role: 'spec', branchHasCommits: false }).outcome).toBe('succeeded');
  });

  it('uses the declared summary as error when a failed result has no error', () => {
    const declared = { outcome: 'failed' as const, summary: 'Tests fail.' };
    expect(decideOutcome({ ...base, declared }).error).toBe('Tests fail.');
  });

  it('prefers the declared error', () => {
    const declared = { outcome: 'failed' as const, summary: 's', error: 'e' };
    expect(decideOutcome({ ...base, declared }).error).toBe('e');
  });

  it('reports the problem of a blocked run', () => {
    const declared = { outcome: 'blocked' as const, summary: 'Cannot do it.' };
    expect(decideOutcome({ ...base, declared, problemText: 'Long text' }).problem).toBe('Long text');
    expect(decideOutcome({ ...base, declared }).problem).toBe('Cannot do it.');
    expect(
      decideOutcome({
        ...base,
        declared: { ...declared, summary: '', error: 'err' },
      }).problem,
    ).toBe('err');
  });

  it('keeps the notes for spec and code on succeeded and blocked', () => {
    const blocked = { outcome: 'blocked' as const, summary: 's' };
    for (const role of ['spec', 'code'] as const) {
      expect(decideOutcome({ ...base, role, notes }).checkpoint).toBe(notes);
      expect(decideOutcome({ ...base, role, notes, declared: blocked }).checkpoint).toBe(notes);
    }
  });

  it('drops the notes on failed and for review', () => {
    const failed = { outcome: 'failed' as const, summary: 's' };
    expect(decideOutcome({ ...base, notes, declared: failed }).checkpoint).toBeNull();
    expect(decideOutcome({ ...base, role: 'review', notes }).checkpoint).toBeNull();
  });
});
