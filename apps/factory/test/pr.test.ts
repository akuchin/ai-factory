import { describe, expect, it } from 'vitest';
import { prBody, prEvidence } from '../src/github/pr';

const base = {
  issue: { repo: 'o/r', tracker: 'github' as const, issueKey: '12', issueUrl: 'https://github.com/o/r/issues/12' },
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
    const body = prBody({
      ...base,
      related: [{ repo: 'org/terraform', number: 7, url: 'https://github.com/org/terraform/pull/7' }],
    });
    expect(body).toContain('Closes #12.');
    expect(body).toContain('## Related pull requests\n\n- org/terraform#7: https://github.com/org/terraform/pull/7');
  });

  it('does not close the issue from a PR in a "with" repository', () => {
    const body = prBody({ ...base, partOf: 'org/tools#12' });
    expect(body).not.toContain('Closes');
    expect(body).toContain('Part of org/tools#12.');
  });
});

describe('findings and rounds in the PR', () => {
  it('lists open findings only in a draft', () => {
    const findings = [
      { source: 'review', severity: 'blocking' as const, title: 'Bug', file: 'a.rs', line: 3 },
      { source: 'qa', severity: 'minor' as const, title: 'Note' },
    ];
    expect(prBody({ ...base, findings, draft: true })).toContain('## Open findings\n\n- **blocking**, review: Bug');
    const ready = prBody({ ...base, findings });
    expect(ready).not.toContain('## Open findings');
    expect(ready).toContain('**minor**, qa: Note');
  });

  it('keeps the first code summary and lists the fix rounds', () => {
    const first = { round: 0, summary: 'Added X. Differences: Y.' };
    const body = prBody({ ...base, codeSummaries: [first, { round: 1, summary: 'Fixed a flaky test.' }] });
    expect(body).toContain('## Summary\n\nAdded X. Differences: Y.');
    expect(body).toContain('## Fix rounds\n\n- Round 1: Fixed a flaky test.');
    expect(prBody({ ...base, codeSummaries: [first] })).not.toContain('## Fix rounds');
  });

  it('shows the spec version and the task page for a story with no spec file', () => {
    const spec = { version: 2, historyUrl: 'u#spec', by: 'auto' as const };
    expect(prBody({ ...base, spec: { ...spec, path: null, url: null } })).toContain(
      'Approved spec: version 2 (approved automatically). Text, history and comments: u#spec',
    );
    const url = 'https://github.com/o/r/blob/b/f.md';
    expect(prBody({ ...base, spec: { ...spec, path: 'docs/specs/f.md', url } })).toContain(
      `[\`docs/specs/f.md\`](${url}) (version 2`,
    );
  });
});

describe('evidence in the PR', () => {
  const run = (role: string, round: number, evidence: string | null, state = 'succeeded') => ({
    id: `${role}-${round}`,
    role,
    round,
    state,
    evidence,
  });

  it('takes the last code run with evidence and the QA run of its round', () => {
    const e = prEvidence([
      run('code', 0, '| 1 | old |'),
      run('qa', 0, 'qa old'),
      run('code', 1, '| 1 | new |'),
      run('qa', 1, 'qa new'),
      run('qa', 1, 'qa failed', 'failed'),
      run('review', 1, 'not used'),
    ]);
    expect(e).toEqual([
      { runId: 'code-1', title: 'Developer, round 1', text: '| 1 | new |' },
      { runId: 'qa-1', title: 'QA, round 1', text: 'qa new' },
    ]);
    expect(prEvidence([run('code', 0, null)])).toEqual([]);
  });

  it('shows the evidence as a section', () => {
    const body = prBody({ ...base, evidence: [{ title: 'Developer, round 0', text: '| # | OK |' }] });
    expect(body).toContain('## Evidence\n\n### Developer, round 0\n\n| # | OK |');
    expect(prBody(base)).not.toContain('## Evidence');
  });
});

describe('open questions in the PR', () => {
  it('shows the answers and the kind of the approval', () => {
    const body = prBody({
      ...base,
      spec: { version: 2, path: 'docs/specs/12-x.md', url: null, historyUrl: 'http://x/tasks/3#spec', by: 'timeout' },
      answers: [
        { version: 1, question: 'Which format?', answer: 'JSON', by: 'person' },
        { version: 2, question: 'Keep the old flag?', answer: 'Yes', by: 'default' },
      ],
    });
    expect(body).toContain('version 2, approved automatically after the timeout of the questions');
    expect(body).toContain('## Answers to the open questions');
    expect(body).toContain('- v1: Which format? → **JSON**\n');
    expect(body).toContain('- v2: Keep the old flag? → **Yes** (no answer in time: the recommended option)');
  });

  it('shows the name of the person who approved, with the Markdown characters escaped', () => {
    const spec = { version: 2, path: 'p.md', url: null, historyUrl: 'http://x/tasks/3#spec' };
    expect(prBody({ ...base, spec: { ...spec, by: 'person', userName: 'Anna Smith' } })).toContain(
      'version 2, approved by Anna Smith)',
    );
    expect(prBody({ ...base, spec: { ...spec, by: 'person', userName: 'A_*[x]<b>`' } })).toContain(
      'approved by A\\_\\*\\[x\\]\\<b\\>\\`)',
    );
    expect(prBody({ ...base, spec: { ...spec, by: 'person', userName: null } })).toContain('approved by a person)');
    expect(prBody({ ...base, spec: { ...spec, by: 'auto', userName: 'Anna' } })).toContain('approved automatically)');
  });

  it('has no section with no answers', () => {
    expect(prBody(base)).not.toContain('open questions');
  });
});
