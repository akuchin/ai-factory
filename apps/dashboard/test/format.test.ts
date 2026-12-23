import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ago,
  canFixChecks,
  cost,
  date,
  dateTime,
  duration,
  errorText,
  stateNote,
  taskWorkMs,
  tokens,
} from '../src/format';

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
  afterEach(() => vi.unstubAllEnvs());

  it('show the day of the time zone of the user, and the clock time only in dateTime', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    const iso = '2026-11-16T20:34:00Z';
    for (const text of [date(iso), dateTime(iso)]) {
      expect(text).toContain('2026');
      expect(text).toContain('17');
    }
    expect(dateTime(iso)).toMatch(/\b0?5.34\b/);
    expect(date(iso)).not.toContain('34');
  });
});

describe('duration', () => {
  it.each([
    [0, '0s'],
    [59_400, '59s'],
    [59_600, '1m 00s'],
    [3_599_000, '59m 59s'],
    [3_600_000, '1h 00m'],
    [86_340_000, '23h 59m'],
    [93_600_000, '1d 2h'],
    [-1, '—'],
    [Number.NaN, '—'],
  ])('shows %d ms as %s', (ms, text) => expect(duration(ms)).toBe(text));
});

describe('cost', () => {
  it.each([
    [0.0123, '$0.012'],
    [1, '$1.00'],
    [12.345, '$12.35'],
  ])('shows %d as %s', (usd, text) => expect(cost(usd)).toBe(text));
});

describe('tokens', () => {
  it.each([
    [999, '999'],
    [1000, '1.0k'],
    [2_340_000, '2.3M'],
  ])('shows %d as %s', (n, text) => expect(tokens(n)).toBe(text));
});

describe('ago', () => {
  const now = Date.parse('2026-01-03T00:00:00Z');
  it.each([
    [-10, 'now'],
    [4, 'now'],
    [5, '5s ago'],
    [60, '1m ago'],
    [3600, '1h ago'],
    [86_399, '23h ago'],
  ])('%d seconds ago is "%s"', (s, text) => expect(ago(new Date(now - s * 1000).toISOString(), now)).toBe(text));

  it('gives the date after one day, and "never" for no time', () => {
    expect(ago('2025-06-15T12:00:00Z', now)).toContain('2025');
    expect(ago(null, now)).toBe('never');
  });
});

describe('stateNote', () => {
  const closed = 'The PR is closed with no merge. To continue, reopen it in 7 days and select "Request changes".';
  it('hides the standard notes', () => {
    expect(stateNote('merged', 'The PR is merged.')).toBeNull();
    expect(stateNote('cancelled', 'Cancelled by a person.')).toBeNull();
    expect(stateNote('pr_ready', 'The PR is open again.')).toBeNull();
    expect(stateNote('merged', ' The PR is merged. ')).toBeNull();
  });
  it('hides an empty note', () => {
    expect(stateNote('merged', null)).toBeNull();
    expect(stateNote('merged', '  ')).toBeNull();
  });
  it('gives a note with more data', () => {
    expect(stateNote('pr_closed', closed)).toBe(closed);
    expect(stateNote('merged', 'Final PR #12, #13.')).toBe('Final PR #12, #13.');
    const story = 'The factory merged the story into epic/5 with no PR.';
    expect(stateNote('merged', story)).toBe(story);
  });
  it('does not hide the standard note of another state', () => {
    expect(stateNote('pr_ready', 'The PR is merged.')).toBe('The PR is merged.');
  });
});

describe('canFixChecks', () => {
  const base = { kind: 'task', state: 'pr_ready' as const, prChecksFailed: ['build'] };
  it('shows the button only for a task in pr_ready with the failed-check mark', () => {
    expect(canFixChecks(base)).toBe(true);
    expect(canFixChecks({ ...base, kind: 'epic' })).toBe(true);
    expect(canFixChecks({ ...base, prChecksFailed: null })).toBe(false);
    expect(canFixChecks({ ...base, state: 'pr_checks' })).toBe(false);
    expect(canFixChecks({ ...base, kind: 'story' })).toBe(false);
  });
});
