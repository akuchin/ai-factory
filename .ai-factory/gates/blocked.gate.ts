/** Gate: an agent result "blocked" moves the task to needs_spec_change. The task does not continue. */
import { describe, expect, it } from 'vitest';
import { startTask, useGateEnvironment } from './harness';

useGateEnvironment();

const pipeline = `version: 1
specApproval: auto
steps:
  code: { agent: gate-scripted }
`;

describe('gate: blocked code run', () => {
  it('waits in needs_spec_change and does not continue without a decision', async () => {
    const task = await startTask({
      pipeline,
      script: (i) =>
        i.step.role === 'code'
          ? { outcome: 'blocked', summary: 'R1 and R2 conflict.', error: 'The spec cannot be done.', problem: '# Problem\n\nR1 and R2 conflict.\n' }
          : {},
    });
    await task.waitState('needs_spec_change');
    await task.settle();
    // "Retry" and an approval are not a decision about the spec.
    await task.signal('retry');
    await task.signal('approveSpec', { version: 1 });
    await task.settle();

    expect(task.runs('code')).toHaveLength(1);
    expect(task.runs('review')).toHaveLength(0);
    expect(task.runs('qa')).toHaveLength(0);
    expect(task.callsOf('openPullRequest')).toHaveLength(0);
    expect(task.states().at(-1)).toBe('needs_spec_change');

    await task.signal('cancel');
    const result = await task.result();
    expect(result.cancelled).toBe(true);
    expect(task.callsOf('openPullRequest')).toHaveLength(0);
  });
});
