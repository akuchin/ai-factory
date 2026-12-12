import { readFileSync } from 'node:fs';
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

describe('App.vue header', () => {
  const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
  it('has the documentation link before the user menu', () => {
    for (const part of ['docsLink', 'i-lucide-book-open', 'target="_blank"', 'rel="noopener"']) {
      expect(source).toContain(part);
    }
    expect(source.indexOf('i-lucide-book-open')).toBeLessThan(source.indexOf('<UserMenu'));
  });
});
