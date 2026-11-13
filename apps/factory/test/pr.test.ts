import { describe, expect, it } from 'vitest';
import { prBody } from '../src/github/pr';

const base = {
  issueNumber: 12,
  taskUrl: 'http://localhost:8080/tasks/3',
  draft: false,
  codeSummaries: [{ round: 0, summary: 'Changed the cache key.' }],
  findings: [],
  spec: null,
  instructions: [],
  commits: [{ sha: 'abcdef1234', subject: 'Change the cache key' }],
};

describe('prBody with "with" repositories', () => {
  it('lists the related PRs in the PR of the main repository', () => {
    const body = prBody({ ...base, related: [{ repo: 'org/terraform', number: 7, url: 'https://github.com/org/terraform/pull/7' }] });
    expect(body).toContain('Closes #12.');
    expect(body).toContain('## Related pull requests\n\n- org/terraform#7: https://github.com/org/terraform/pull/7');
  });

  it('does not close the issue from a PR in a "with" repository', () => {
    const body = prBody({ ...base, partOf: 'org/tools#12' });
    expect(body).not.toContain('Closes');
    expect(body).toContain('Part of org/tools#12.');
  });
});
