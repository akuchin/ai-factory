/** Gate: after maxFixRounds with a blocking finding of review or QA, the result is a draft PR. */
import { describe, expect, it } from 'vitest';
import { blockingOf, startTask, useGateEnvironment } from './harness';

useGateEnvironment();

describe('gate: round limit', () => {
  it.each([
    { role: 'review', maxFixRounds: 2 },
    { role: 'qa', maxFixRounds: 1 },
  ])('opens a draft PR when $role still has a blocking finding after $maxFixRounds fix rounds', async ({ role, maxFixRounds }) => {
    const pipeline = `version: 1
specApproval: auto
maxFixRounds: ${maxFixRounds}
steps:
  ${role}: { agent: gate-scripted }
`;
    const task = await startTask({
      pipeline,
      script: (i) =>
        i.step.role === role ? { findings: [{ source: role as 'review' | 'qa', severity: 'blocking', title: 'Still not correct' }] } : {},
    });
    const result = await task.result();

    expect(result.draft).toBe(true);
    expect(result.openFindings).toBeGreaterThan(0);
    // The first code run and one run for each fix round. No more.
    expect(task.runs('code')).toHaveLength(maxFixRounds + 1);
    const prs = task.callsOf('openPullRequest');
    expect(prs).toHaveLength(1);
    expect(prs[0]!.input.draft).toBe(true);
    expect(blockingOf(prs[0]!.input.findings).length).toBeGreaterThan(0);
    expect(task.states().at(-1)).toBe('pr_ready');
  });

  it('opens a ready PR when no blocking finding remains (control)', async () => {
    const task = await startTask({ pipeline: 'version: 1\nspecApproval: auto\n' });
    const result = await task.result();
    expect(result.draft).toBe(false);
    expect(task.callsOf('openPullRequest')[0]!.input.draft).toBe(false);
  });
});
