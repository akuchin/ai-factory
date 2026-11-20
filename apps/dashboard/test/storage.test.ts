import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSpecLang, readStored, writeSpecLang, writeStored } from '../src/storage';

afterEach(() => vi.unstubAllGlobals());

describe('stored values', () => {
  it('writes and reads a value', () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
    });
    writeStored('k', 'v');
    expect(readStored('k')).toBe('v');
    expect(readStored('none')).toBeNull();
  });

  it('gives null when getItem throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readStored('k')).toBeNull();
  });

  it('does not throw when setItem throws', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => writeStored('k', 'v')).not.toThrow();
  });

  it('works with no localStorage', () => {
    expect(readStored('k')).toBeNull();
    expect(() => writeStored('k', 'v')).not.toThrow();
  });
});

describe('spec language', () => {
  it('gives en for no value, an unknown value, or blocked storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    expect(readSpecLang()).toBe('en');
    vi.stubGlobal('localStorage', { getItem: () => 'de' });
    expect(readSpecLang()).toBe('en');
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readSpecLang()).toBe('en');
  });

  it('gives ru after writeSpecLang', () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
    });
    writeSpecLang('ru');
    expect(readSpecLang()).toBe('ru');
  });
});
