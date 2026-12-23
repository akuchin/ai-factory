import { describe, expect, it } from 'vitest';
import { MAX_BODY, onboardingPrBody } from '../src/bootstrap/pr-body';
import { startedOnboarding } from '../src/temporal/onboarding';

const redact = (text: string) => text.split('s3cret-value').join('***');
const long = `${'x'.repeat(100_000)}\nthe last line @octocat s3cret-value`;

describe('onboarding PR body', () => {
  const report = {
    ...startedOnboarding('o/r', 3),
    problems: [{ title: '@octocat s3cret-value', detail: '```\nescaped @team' }],
    decisions: Array.from({ length: 200 }, () => ({ title: 't', detail: 'd'.repeat(5_000) })),
    commands: [{ command: 'echo s3cret-value @octocat', ok: true }],
    rounds: [
      {
        round: 1,
        result: 'failed' as const,
        sha: 'a',
        errors: [],
        steps: [
          {
            id: 'check' as const,
            status: 'fail' as const,
            exitCode: 1,
            seconds: 2,
            detail: '',
            tail: [long],
            findings: [],
          },
        ],
      },
    ],
  };
  const body = onboardingPrBody(report, 'The check failed: s3cret-value', redact);

  it('has no secret and notifies no user', () => {
    expect(body).not.toContain('s3cret-value');
    expect(body).not.toMatch(/@[a-z]/);
    expect(body).toContain('the last line');
  });

  it('keeps a code fence of the agent inside its block', () => {
    expect(body).toContain('````text\n```\nescaped');
  });

  it('cuts long parts, marks the cut, and stays below the limit of GitHub', () => {
    expect(body).toContain('[cut]');
    expect(body.length).toBeLessThan(MAX_BODY + 100);
  });
});
