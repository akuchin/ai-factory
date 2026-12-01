import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { compilePattern, patternGroups, taskPrefix, withPrefix } from '../src/domain/commit-message';
import { commitPrefix, prTitle } from '../src/domain/task';

const PATTERN =
  '^\\s*(?i)((([A-Z0-9]{2,10}-[0-9]{2,10})|Initial|TECH|CI)|(\\[(([A-Z0-9]{2,10}-[0-9]{2,10})|TECH|CI)\\])|(Merge|Revert)).*';
const commit = { pattern: PATTERN, prefix: 'TECH' };

describe('commit message pattern', () => {
  it('removes the inline flag and adds the flag i', () => {
    expect(compilePattern('^(?i)(a)')).toEqual({ source: '^(a)', flags: 'i' });
    expect(compilePattern('^(a)')).toEqual({ source: '^(a)', flags: '' });
  });

  it('counts the capture groups', () => {
    expect(patternGroups('^(a)(b)')).toBe(2);
    expect(patternGroups('^a')).toBe(0);
    expect(() => patternGroups('(')).toThrow();
  });

  it('adds the prefix to the first line only when it does not match', () => {
    expect(withPrefix('Parse it', null)).toBe('Parse it');
    expect(withPrefix('Parse it', commit)).toBe('TECH Parse it');
    expect(withPrefix('tech x', commit)).toBe('tech x');
    expect(withPrefix('Add it\n\nbody line', commit)).toBe('TECH Add it\n\nbody line');
    expect(withPrefix('Merge main into factory/12', commit)).toBe('Merge main into factory/12');
  });

  it('finds the task prefix', () => {
    const gh = (title: string) => ({ tracker: 'github' as const, key: '1', title });
    expect(taskPrefix(gh('TECH Bump node'), PATTERN)).toBe('TECH');
    expect(taskPrefix(gh('[CI] Fix the build'), PATTERN)).toBe('[CI]');
    expect(taskPrefix(gh('ABC-12 Login page'), PATTERN)).toBe('ABC-12');
    expect(taskPrefix(gh('Fix the login'), PATTERN)).toBeNull();
    expect(taskPrefix({ tracker: 'jira', key: 'PROJ-77', title: 'x' }, PATTERN)).toBe('PROJ-77');
    expect(taskPrefix({ tracker: 'jira', key: 'PROJ', title: 'x' }, '^(\\d+-\\d+)')).toBeNull();
  });

  it('makes the PR title', () => {
    const jira = { tracker: 'jira' as const, issueKey: 'PROJ-7', title: 'Title' };
    const github = { tracker: 'github' as const, issueKey: '3', title: 'Title' };
    expect(prTitle(jira)).toBe('PROJ-7 Title');
    expect(prTitle(github)).toBe('Title');
    expect(prTitle({ ...github, title: 'Epic: Title', commitMessage: commit })).toBe('TECH Epic: Title');
  });

  it('gives the agent the Jira key as the commit prefix also with no pattern', () => {
    const jira = { tracker: 'jira' as const, issueKey: 'PROJ-7' };
    const github = { tracker: 'github' as const, issueKey: '3' };
    expect(commitPrefix({ ...jira, commitMessage: null })).toBe('PROJ-7');
    expect(commitPrefix({ ...github, commitMessage: null })).toBeNull();
    expect(commitPrefix({ ...github, commitMessage: commit })).toBe('TECH');
  });
});

describe('commit-msg hook', () => {
  it('adds the prefix and keeps a merge message', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hook-'));
    const conf = join(dir, 'c.json');
    const { source, flags } = compilePattern(PATTERN);
    writeFileSync(conf, JSON.stringify({ pattern: source, flags, prefix: 'TECH' }));
    const original = readFileSync(new URL('../scripts/commit-msg', import.meta.url), 'utf8');
    const hook = join(dir, 'hook.js');
    writeFileSync(hook, original.replace('/work/in/commit-message.json', conf));
    const run = (message: string) => {
      const file = join(dir, 'msg');
      writeFileSync(file, message);
      execFileSync('node', [hook, file]);
      return readFileSync(file, 'utf8');
    };
    expect(run('Parse empty input\n')).toBe('TECH Parse empty input\n');
    expect(run('Merge main into factory/12\n')).toBe('Merge main into factory/12\n');
  });
});
