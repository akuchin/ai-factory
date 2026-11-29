import { describe, expect, it } from 'vitest';
import type { WithChoiceDto } from '@ai-factory/shared';
import { checkedPaths, repoRows, showsRepoChoice, toggleRepo } from '../src/repoChoice';

const choices: WithChoiceDto[] = [
  { repo: 'o/api', path: 'api', always: false, hasBranch: false },
  { repo: 'o/web', path: 'web', always: false, hasBranch: false },
  { repo: 'o/shared', path: 'shared', always: true, hasBranch: false },
  { repo: 'o/docs', path: 'docs', always: false, hasBranch: true },
];

describe('repoRows', () => {
  it('checks all repositories when the agent gave no list', () => {
    expect(repoRows(choices, { repos: null }, null).every((r) => r.checked)).toBe(true);
  });

  it('checks the agent list and keeps the always and the branch repositories checked and locked', () => {
    const rows = repoRows(choices, { repos: ['api'] }, null);
    expect(rows.map((r) => [r.path, r.checked, r.locked])).toEqual([
      ['api', true, false],
      ['web', false, false],
      ['shared', true, true],
      ['docs', true, true],
    ]);
  });

  it('prefers the list of the person', () => {
    expect(checkedPaths(repoRows(choices, { repos: ['api'] }, ['web']))).toEqual(['web', 'shared', 'docs']);
  });
});

describe('toggleRepo', () => {
  it('unchecks a checked repository and checks an unchecked one', () => {
    const rows = repoRows(choices, { repos: ['api'] }, null);
    expect(toggleRepo(rows, 'api')).toEqual(['shared', 'docs']);
    expect(toggleRepo(rows, 'web')).toEqual(['api', 'web', 'shared', 'docs']);
  });
});

describe('showsRepoChoice', () => {
  it('shows for the setting "spec" with repositories, not for an epic', () => {
    const t = { withSelection: 'spec' as const, withChoices: choices, kind: 'task' as const };
    expect(showsRepoChoice(t)).toBe(true);
    expect(showsRepoChoice({ ...t, kind: 'epic' })).toBe(false);
    expect(showsRepoChoice({ ...t, withSelection: 'all' })).toBe(false);
    expect(showsRepoChoice({ ...t, withChoices: [] })).toBe(false);
  });
});
