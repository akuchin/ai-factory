import { beforeEach, describe, expect, it, vi } from 'vitest';

const load = async () => (await import('../../src/composables/useTheme')).useTheme();

describe('the theme', () => {
  beforeEach(() => vi.resetModules());

  it('stays after the page loads again', async () => {
    (await load()).setTheme('nord');
    expect(document.documentElement.dataset.theme).toBe('nord');
    vi.resetModules();
    expect((await load()).theme.value).toBe('nord');
  });

  it('is the default one when the stored value is not a theme', async () => {
    localStorage.setItem('theme-preset', 'pink');
    expect((await load()).theme.value).toBe('github');
  });
});
