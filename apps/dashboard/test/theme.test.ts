import { describe, expect, it } from 'vitest';
import { parseThemeChoice, resolveTheme } from '../src/theme';

describe('theme', () => {
  it('takes only a known stored choice', () => {
    expect(parseThemeChoice('dark')).toBe('dark');
    expect(parseThemeChoice('light')).toBe('light');
    expect(parseThemeChoice('blue')).toBe('system');
    expect(parseThemeChoice(null)).toBe('system');
  });

  it('follows the system only for the system choice', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});
