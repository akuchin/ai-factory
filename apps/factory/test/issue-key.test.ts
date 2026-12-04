import { describe, expect, it } from 'vitest';
import { branchFor, branchOf, epicBranchFor } from '../src/domain/branches';
import { githubIssueNumber, githubIssueRef, prTitle, workflowIdFor } from '../src/domain/task';
import { closesLine, prBody } from '../src/github/pr';
import { specPathFor } from '../src/pipeline/load';

const github = {
  repo: 'o/r',
  tracker: 'github' as const,
  issueKey: '12',
  issueNumber: 12,
  title: 'Title',
  branchPrefix: 'factory',
};
const jira = {
  repo: 'o/r',
  tracker: 'jira' as const,
  issueKey: 'PROJ-123',
  issueNumber: null,
  title: 'Title',
  branchPrefix: 'factory',
};

describe('the issue key in the names', () => {
  it('makes the workflow ID of both trackers', () => {
    expect(workflowIdFor({ repo: 'o/r', tracker: 'github', key: '12' })).toBe('task:o/r#12');
    expect(workflowIdFor({ repo: 'o/r', tracker: 'jira', key: 'PROJ-123' })).toBe('task:jira:PROJ-123');
  });

  it('makes the branches of a GitHub task as before', () => {
    expect(branchFor(github)).toBe('factory/12');
    expect(branchOf({ ...github, storyKey: 's1' })).toBe('factory/12-s1');
    expect(epicBranchFor(github)).toBe('factory/epic-12');
  });

  it('starts the branches with the branch prefix of the task', () => {
    const prefixed = { ...github, branchPrefix: 'team/ng' };
    expect(branchFor(prefixed)).toBe('team/ng/12');
    expect(branchOf({ ...prefixed, storyKey: 's1' })).toBe('team/ng/12-s1');
    expect(epicBranchFor(prefixed)).toBe('team/ng/epic-12');
  });

  it('makes the branches of a Jira task from the key', () => {
    expect(branchOf({ ...jira, storyKey: '' })).toBe('factory/PROJ-123');
    expect(branchOf({ ...jira, storyKey: 's1' })).toBe('factory/PROJ-123-s1');
    expect(epicBranchFor(jira)).toBe('factory/epic-PROJ-123');
  });

  it('starts the PR title of a Jira task with the key', () => {
    expect(prTitle(github)).toBe('Title');
    expect(prTitle(jira)).toBe('PROJ-123 Title');
  });

  it('uses the key in the spec path', () => {
    expect(specPathFor('docs/{issue}-{slug}.md', jira.issueKey, 'Add It')).toBe('docs/PROJ-123-add-it.md');
  });

  it('gives the number of a GitHub task and throws for a Jira task', () => {
    expect(githubIssueNumber(github)).toBe(12);
    expect(() => githubIssueNumber(jira)).toThrow(Error);
    expect(githubIssueRef(12, 't', 'u')).toEqual({ tracker: 'github', key: '12', number: 12, title: 't', url: 'u' });
  });
});

describe('the PR body of a Jira task', () => {
  const base = {
    taskUrl: 'http://f/tasks/1',
    draft: false,
    codeSummaries: [],
    findings: [],
    spec: null,
    instructions: [],
    commits: [],
  };
  const issue = (t: typeof github | typeof jira) => ({ ...t, issueUrl: 'https://x.atlassian.net/browse/PROJ-123' });

  it('links the issue in place of "Closes"', () => {
    expect(prBody({ ...base, issue: issue(jira) })).toContain(
      'Issue: [PROJ-123](https://x.atlassian.net/browse/PROJ-123).',
    );
    expect(prBody({ ...base, issue: issue(jira) })).not.toContain('Closes');
    expect(closesLine(issue(github))).toBe('Closes #12.');
  });

  it('names the epic of a story with the key', () => {
    const story = { key: 's1', epicUrl: 'http://f/tasks/2' };
    expect(prBody({ ...base, issue: issue(jira), story })).toContain('of the epic PROJ-123.');
    expect(prBody({ ...base, issue: issue(github), story })).toContain('of the epic #12.');
  });
});
