import { describe, expect, it } from 'vitest';
import { noRunnersText, runnerMatches } from '../src/runner/labels';

const server = { name: 'server', labels: ['linux', 'dind', 'java'] };

describe('runnerMatches', () => {
  it('R3: needs all labels of the repository', () => {
    expect(runnerMatches(server, ['java', 'dind'])).toBe(true);
    expect(runnerMatches({ name: 'a', labels: ['linux'] }, ['linux', 'dind'])).toBe(false);
  });

  it('R4: the name is a label', () => {
    expect(runnerMatches(server, ['server'])).toBe(true);
    expect(runnerMatches(server, ['server', 'java'])).toBe(true);
    expect(runnerMatches({ name: 'other', labels: [] }, ['server'])).toBe(false);
  });

  it('R5: an empty list matches no runner', () => {
    expect(runnerMatches(server, [])).toBe(false);
  });
});

describe('noRunnersText', () => {
  it('lists the labels or "none"', () => {
    expect(noRunnersText(['java', 'dind'])).toBe('No runners (labels: java, dind)');
    expect(noRunnersText([])).toBe('No runners (labels: none)');
  });
});
