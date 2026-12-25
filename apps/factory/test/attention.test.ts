import { describe, expect, it } from 'vitest';
import type { Finding, RunDto, SpecProblemDto, SpecVersionDto, TaskState } from '@ai-factory/shared';
import { TASK_STATES, taskStatus } from '@ai-factory/shared';
import { type AttentionInput, taskAttention } from '../src/domain/attention';

const run = (o: Partial<RunDto>): RunDto =>
  ({
    id: 'r',
    role: 'code',
    round: 1,
    prRound: 0,
    error: null,
    findings: [],
    startedAt: '2026-01-01T00:00:00Z',
    ...o,
  }) as RunDto;

const spec = (o: Partial<SpecVersionDto>): SpecVersionDto =>
  ({ version: 1, questions: null, answers: [], ...o }) as SpecVersionDto;

const problem = (content: string, resolvedAt: string | null): SpecProblemDto =>
  ({ id: 1, content, resolvedAt }) as SpecProblemDto;

const finding = (severity: Finding['severity'], title: string): Finding => ({ source: 's', severity, title });

const input = (o: Partial<AttentionInput> & { state: TaskState }): AttentionInput => ({
  step: null,
  note: null,
  error: null,
  prUrl: null,
  prRound: 0,
  runs: [],
  specVersions: [],
  problems: [],
  ...o,
});

const question = (id: string, text: string) => ({ id, question: text, options: ['a'], recommended: 0 });

describe('taskAttention', () => {
  it('failed: the task error, else the newest run error', () => {
    expect(taskAttention(input({ state: 'failed', error: 'boom' }))).toEqual({ reason: 'failed', details: ['boom'] });
    const runs = [
      run({ error: 'new', startedAt: '2026-02-01T00:00:00Z' }),
      run({ error: 'old' }),
      run({ error: null, startedAt: '2026-03-01T00:00:00Z' }),
    ];
    expect(taskAttention(input({ state: 'failed', runs }))).toEqual({ reason: 'failed', details: ['new'] });
  });

  it.each([
    { step: 'spec', details: ['spec run'] },
    { step: 'baseline', details: ['baseline run'] },
  ])('failed in the step $step: the newest run error of a run of the task', ({ step, details }) => {
    const runs = [
      run({ step: 'spec', error: 'spec run' }),
      run({ step: 'base-commit', kind: 'baseline', error: 'baseline run', startedAt: '2026-02-01T00:00:00Z' }),
    ];
    expect(taskAttention(input({ state: 'failed', step, runs }))?.details).toEqual(details);
  });

  it('stopped: the note and the run error', () => {
    expect(taskAttention(input({ state: 'stopped', note: 'by a person', runs: [run({ error: 'e' })] }))).toEqual({
      reason: 'stopped',
      details: ['by a person', 'e'],
    });
  });

  it('spec_questions: only the open question', () => {
    const v = spec({
      version: 2,
      questions: [question('a', 'Q1?'), question('b', 'Q2?')],
      answers: [{ questionId: 'a', choice: 0, text: null, by: 'person' }],
    });
    const old = spec({ version: 1, questions: [question('z', 'Old?')] });
    expect(taskAttention(input({ state: 'spec_review', specVersions: [v, old] }))).toEqual({
      reason: 'spec_questions',
      details: ['Q2?'],
    });
  });

  it('spec_review: all answered, or no questions', () => {
    const answered = spec({
      version: 3,
      questions: [question('a', 'Q?')],
      answers: [{ questionId: 'a', choice: 0, text: null, by: 'default' }],
    });
    const expected = { reason: 'spec_review', details: ['Spec v3 waits for approval.'] };
    expect(taskAttention(input({ state: 'spec_review', specVersions: [answered] }))).toEqual(expected);
    expect(taskAttention(input({ state: 'spec_review', specVersions: [spec({ version: 3 })] }))).toEqual(expected);
  });

  it('needs_spec_change: only the open problems', () => {
    const problems = [problem('done', '2026-01-01'), problem('open', null)];
    expect(taskAttention(input({ state: 'needs_spec_change', problems }))).toEqual({
      reason: 'needs_spec_change',
      details: ['open'],
    });
  });

  it('epic_blocked: the note', () => {
    expect(taskAttention(input({ state: 'epic_blocked', note: 'story x failed' }))).toEqual({
      reason: 'epic_blocked',
      details: ['story x failed'],
    });
  });

  it('blocking_findings: only blocking findings of the newest round', () => {
    const runs = [
      run({ role: 'review', prRound: 0, round: 1, findings: [finding('blocking', 'old')] }),
      run({ role: 'review', prRound: 1, round: 1, findings: [finding('blocking', 'older round')] }),
      run({ role: 'review', prRound: 1, round: 2, findings: [finding('blocking', 'B1'), finding('major', 'M1')] }),
      run({ role: 'qa', prRound: 1, round: 2, findings: [finding('blocking', 'B2')] }),
    ];
    expect(taskAttention(input({ state: 'pr_ready', runs }))).toEqual({
      reason: 'blocking_findings',
      details: ['B1', 'B2'],
    });
  });

  it('pr_review: no blocking finding', () => {
    const runs = [run({ role: 'review', prRound: 1, round: 1, findings: [finding('major', 'M')] })];
    expect(taskAttention(input({ state: 'pr_ready', runs, prUrl: 'https://x/pr/1' }))).toEqual({
      reason: 'pr_review',
      details: ['https://x/pr/1'],
    });
    expect(taskAttention(input({ state: 'pr_ready' }))).toEqual({ reason: 'pr_review', details: [] });
  });

  it('gives null for each active and done state', () => {
    for (const s of TASK_STATES) {
      const status = taskStatus(s);
      if (status === 'active' || status === 'done') expect(taskAttention(input({ state: s }))).toBeNull();
    }
  });

  it('makes one short line per detail, 10 lines at most', () => {
    const problems = Array.from({ length: 12 }, (_, i) => problem(i === 0 ? `a\nb\r\n c` : 'x'.repeat(400), null));
    const a = taskAttention(input({ state: 'needs_spec_change', problems }));
    expect(a?.details).toHaveLength(10);
    expect(a?.details[0]).toBe('a b c');
    expect(a?.details[1]).toBe(`${'x'.repeat(299)}…`);
    expect(taskAttention(input({ state: 'epic_blocked', note: '  \n ' }))?.details).toEqual([]);
  });
});
