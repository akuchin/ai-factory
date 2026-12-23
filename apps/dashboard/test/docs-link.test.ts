import { describe, expect, it } from 'vitest';
import { docsLink } from '../src/docs-link';

describe('docsLink', () => {
  it('gives the address on a page that is not public', () => {
    expect(docsLink(false, 'https://d.test/')).toBe('https://d.test/');
  });
  it('gives no link on a public page', () => {
    expect(docsLink(true, 'https://d.test/')).toBeNull();
  });
  it('gives no link when docsUrl is null', () => {
    expect(docsLink(false, null)).toBeNull();
  });
});
