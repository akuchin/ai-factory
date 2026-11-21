import { describe, expect, it } from 'vitest';
import { matchesText } from '@ai-factory/shared';
import { pageCount, pageWindow } from '../src/board';

describe('pageWindow', () => {
  it('fills the first page with the live rows and then the finished rows', () => {
    expect(pageWindow(1, 10, 4)).toEqual({ live: { start: 0, end: 4 }, finished: { offset: 0, limit: 6 } });
  });

  it('takes no finished row while the live rows fill the page', () => {
    expect(pageWindow(1, 10, 25)).toEqual({ live: { start: 0, end: 10 }, finished: { offset: 0, limit: 0 } });
  });

  it('starts the finished rows after the part that the earlier page showed', () => {
    expect(pageWindow(3, 10, 25)).toEqual({ live: { start: 20, end: 25 }, finished: { offset: 0, limit: 5 } });
    expect(pageWindow(4, 10, 25)).toEqual({ live: { start: 25, end: 25 }, finished: { offset: 5, limit: 10 } });
  });

  it('counts at least one page', () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(21, 10)).toBe(3);
  });
});

describe('matchesText', () => {
  const t = { repo: 'org/Shop', issueNumber: 42, title: 'Add a Cart' };

  it('matches a part of the repository, the issue number, or the title, in any case', () => {
    expect(matchesText(t, 'shop')).toBe(true);
    expect(matchesText(t, 'shop#42')).toBe(true);
    expect(matchesText(t, '#4')).toBe(true);
    expect(matchesText(t, ' CART ')).toBe(true);
    expect(matchesText(t, '')).toBe(true);
    expect(matchesText(t, 'basket')).toBe(false);
  });
});
