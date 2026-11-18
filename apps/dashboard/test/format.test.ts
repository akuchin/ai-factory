import { describe, expect, it } from 'vitest';
import { SPEC_APPROVAL_KINDS, SPEC_APPROVAL_TITLES } from '@ai-factory/shared';
import {
  countOrDash,
  powerBadgeClass,
  date,
  dateTime,
  errorText,
  specApprovalShort,
  stateNote,
  taskWorkMs,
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
  const iso = '2026-11-16T12:34:00Z';
  it('show the day, and the day with the clock time', () => {
    expect(date(iso)).toBe(new Date(iso).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }));
    expect(date(iso)).toMatch(/2026/);
    expect(dateTime(iso)).toMatch(/2026/);
    expect(dateTime(iso).length).toBeGreaterThan(date(iso).length);
  });
});

describe('countOrDash', () => {
  it('gives a dash for 0', () => expect(countOrDash(0)).toBe('—'));
  it('gives the number as text', () => {
    expect(countOrDash(1)).toBe('1');
    expect(countOrDash(12)).toBe('12');
  });
});

describe('specApprovalShort', () => {
  it('gives the short text of each kind', () => {
    expect(specApprovalShort('person')).toBe('person');
    expect(specApprovalShort('auto')).toBe('auto');
    expect(specApprovalShort('no_questions')).toBe('no questions');
    expect(specApprovalShort('timeout')).toBe('timeout');
  });
  it('gives a dash for null', () => expect(specApprovalShort(null)).toBe('—'));
});

describe('SPEC_APPROVAL_TITLES', () => {
  it('keeps the order and the labels of the cards', () => {
    expect(SPEC_APPROVAL_KINDS).toEqual(['person', 'no_questions', 'timeout', 'auto']);
    expect(SPEC_APPROVAL_KINDS.map((k) => SPEC_APPROVAL_TITLES[k].title)).toEqual([
      'Approved by a person',
      'No open questions',
      'Questions timeout',
      'Mode "auto"',
    ]);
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

describe('powerBadgeClass', () => {
  it('maps each power state to a badge class', () => {
    expect(powerBadgeClass('ready')).toBe('ok');
    expect(powerBadgeClass('starting')).toBe('warn');
    expect(powerBadgeClass('stopping')).toBe('warn');
    expect(powerBadgeClass('stopped')).toBe('info');
  });
});
