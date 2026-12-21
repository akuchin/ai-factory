import { describe, expect, it } from 'vitest';
import { readTemplate } from '../src/templates';

describe('the factory templates', () => {
  it('reads the login callback page', () => {
    const page = readTemplate('login-callback.html');
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).toContain("location.pathname.replace('/callback/', '/token/')");
  });

  it('reads the text of the bootstrap PR', () => {
    expect(readTemplate('bootstrap-pr.md')).toContain('only from the default branch');
  });

  it('names the folder when a template is missing', () => {
    expect(() => readTemplate('nope.md')).toThrow(/The factory file nope\.md is not in .*templates/);
  });
});
