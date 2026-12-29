import { describe, expect, it } from 'vitest';
import { UNKNOWN_AUTHOR } from '../src/domain/pr';
import { prOfRemark, reviewAnswers } from '../src/domain/pr-answers';

const lead = { repo: 'o/a', number: 7 };
const at = (prRepo: string | null, prNumber: number | null) => ({ prRepo, prNumber });
const review = (o: Partial<Parameters<typeof reviewAnswers>[0]['reviews'][number]> = {}) => ({
  prRound: 1,
  author: 'alice',
  body: 'Why?',
  kind: null,
  reply: null,
  comments: [],
  ...o,
});

describe('prOfRemark', () => {
  it('gives the lead PR for a remark with no repository or no number, and another PR for another number', () => {
    expect(prOfRemark(lead, at(null, 3))).toEqual(lead);
    expect(prOfRemark(lead, at('o/x', null))).toEqual(lead);
    expect(prOfRemark(lead, at('o/a', 8))).toEqual({ repo: 'o/a', number: 8 });
  });
});

describe('reviewAnswers', () => {
  it('gives the lead PR first, and each other PR with a known reviewer, with each person one time', () => {
    const out = reviewAnswers({
      lead,
      prRound: 1,
      reviews: [],
      reviewers: [
        { author: 'bob', ...at('o/x', 4) },
        { author: 'alice', ...at(null, null) },
        { author: 'alice', ...at('o/a', 7) },
        { author: UNKNOWN_AUTHOR, ...at('o/y', 5) },
      ],
    });
    expect(out.prs).toEqual([
      { repo: 'o/a', number: 7, reviewers: ['alice'] },
      { repo: 'o/x', number: 4, reviewers: ['bob'] },
    ]);
    expect(out.reviewers).toEqual(['bob', 'alice']);
  });

  it('gives no reviewer and no answer for a review of an unknown author, but counts its kinds', () => {
    const out = reviewAnswers({
      lead,
      prRound: 1,
      reviews: [review({ author: UNKNOWN_AUTHOR, kind: 'no_change', reply: 'No.', comments: [{ kind: 'test' }] })],
      reviewers: [{ author: UNKNOWN_AUTHOR, ...at(null, null) }],
    });
    expect(out.reviewers).toEqual([]);
    expect(out.answers).toEqual([]);
    expect(out.counts).toMatchObject({ no_change: 1, test: 1 });
    expect(out.prs).toEqual([{ ...lead, reviewers: [] }]);
  });

  it('answers only the no_change reviews of this round that have a reply', () => {
    const { answers, counts } = reviewAnswers({
      lead,
      prRound: 1,
      reviews: [
        review({ kind: 'no_change', reply: 'Because.' }),
        review({ kind: 'no_change', reply: ' ' }),
        review({ kind: 'test', reply: 'A test.' }),
        review({ prRound: 0, kind: 'no_change', reply: 'Old.' }),
      ],
      reviewers: [],
    });
    expect(answers).toEqual([{ question: 'Why?', answer: 'Because.' }]);
    expect(counts).toMatchObject({ no_change: 2, test: 1 });
  });
});
