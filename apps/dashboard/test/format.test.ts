import { describe, expect, it } from 'vitest';
import { date, dateTime, errorText, taskWorkMs } from '../src/format';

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

describe('date and dateTime', () => {
  const iso = '2026-11-16T12:34:00Z';
  it('show the day, and the day with the clock time', () => {
    expect(date(iso)).toBe(new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }));
    expect(date(iso)).toMatch(/2026/);
    expect(dateTime(iso)).toMatch(/2026/);
    expect(dateTime(iso).length).toBeGreaterThan(date(iso).length);
  });
});
