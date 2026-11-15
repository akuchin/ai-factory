/** Gate: with specApproval "manual", a task does not go to coding with no spec approval. */
import { describe, expect, it } from 'vitest';
import { specOutput, startTask, useGateEnvironment } from './harness';

useGateEnvironment();

const pipeline = `version: 1
specApproval: manual
steps:
  spec: { agent: gate-scripted }
`;

describe('gate: spec approval', () => {
  it('does not start the code step before a person approves the spec', async () => {
    // The spec run takes some time, so the first approval comes before the spec exists.
    const task = await startTask({ pipeline, script: (i) => (i.step.role === 'spec' ? { ...specOutput(), delayMs: 1000 } : {}) });
    await task.signal('approveSpec', { version: 1 });
    await task.waitState('spec_review');

    // Signals that are not an approval.
    await task.signal('retry');
    await task.signal('resolveProblem', { action: 'continue', instruction: 'Start the code.' });
    await task.settle();

    expect(task.states()).not.toContain('coding');
    expect(task.runs('code')).toHaveLength(0);
    expect(task.callsOf('commitSpec')).toHaveLength(0);
    expect(task.states().at(-1)).toBe('spec_review');

    // The approval of the version in the review starts the code step.
    await task.signal('approveSpec', { version: 1 });
    await task.result();
    const states = task.states();
    expect(states.indexOf('coding')).toBeGreaterThan(states.indexOf('spec_review'));
    expect(task.callsOf('commitSpec').map((c) => c.input.version)).toEqual([1]);
    expect(states.at(-1)).toBe('pr_ready');
  });
});
