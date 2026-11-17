import { describe, expect, it } from 'vitest';
import { parseQuestions } from '../src/agent/questions';

describe('parseQuestions', () => {
  it('reads an empty list as no questions', () => {
    expect(parseQuestions('[]')).toEqual({ ok: true, questions: [] });
  });

  it('reads a correct question', () => {
    const q = { id: 'q1', question: 'Which format?', options: ['JSON', 'YAML'], recommended: 1 };
    expect(parseQuestions(JSON.stringify([q]))).toEqual({ ok: true, questions: [q] });
  });

  it('refuses a missing file, so that a lost file does not approve the spec', () => {
    expect(parseQuestions(null)).toMatchObject({ ok: false, error: expect.stringContaining('did not write') });
  });

  it('refuses a file that is not correct', () => {
    const q = { id: 'q1', question: 'Q?', options: ['A', 'B'], recommended: 0 };
    expect(parseQuestions('{')).toMatchObject({ ok: false });
    expect(parseQuestions(JSON.stringify([{ ...q, recommended: 2 }]))).toMatchObject({ ok: false });
    expect(parseQuestions(JSON.stringify([{ ...q, options: ['A'] }]))).toMatchObject({ ok: false });
    expect(parseQuestions(JSON.stringify([q, q]))).toMatchObject({ ok: false });
    expect(parseQuestions(JSON.stringify({ questions: [q] }))).toMatchObject({ ok: false });
  });
});
