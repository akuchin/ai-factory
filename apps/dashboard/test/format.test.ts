import { describe, expect, it } from 'vitest';
import { errorText, taskWorkMs } from '../src/format';

describe('errorText', () => {
  it('gives the message of an Error', () => expect(errorText(new Error('boom'))).toBe('boom'));
  it('gives a string as it is', () => expect(errorText('plain')).toBe('plain'));
  it('converts another value to a string', () => expect(errorText({ a: 1 })).toBe('[object Object]'));
});

describe('taskWorkMs', () => {
  it('gives runMs when no run is active', () => {
    expect(taskWorkMs({ runMs: 5000, activeRunStartedAt: null }, Date.parse('2026-01-01T00:10:00Z'))).toBe(5000);
  });
  it('adds the time of the active run', () => {
    const now = Date.parse('2026-01-01T00:01:00Z');
    expect(taskWorkMs({ runMs: 5000, activeRunStartedAt: '2026-01-01T00:00:00Z' }, now)).toBe(65000);
  });
});
