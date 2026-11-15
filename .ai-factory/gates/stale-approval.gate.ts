/** Gate: an approval of an old spec version has no effect. */
import { describe, expect, it } from 'vitest';
import { startTask, useGateEnvironment } from './harness';

useGateEnvironment();

describe('gate: approval of an old spec version', () => {
  it('ignores the approval of v1 while v2 waits for the review', async () => {
    const task = await startTask({ pipeline: 'version: 1\nspecApproval: manual\n' });
    await task.waitState('spec_review');
    await task.signal('requestChanges');
    await task.waitState('spec_review', 2);
    expect(task.runs('spec').map((c) => c.result?.specVersion)).toEqual([1, 2]);

    // A page that was open during the revision sends the old version.
    await task.signal('approveSpec', { version: 1 });
    await task.settle();
    expect(task.states().at(-1)).toBe('spec_review');
    expect(task.states()).not.toContain('coding');
    expect(task.states()).not.toContain('failed');
    expect(task.callsOf('commitSpec')).toHaveLength(0);
    expect(task.runs('code')).toHaveLength(0);

    // The approval of the version in the review works.
    await task.signal('approveSpec', { version: 2 });
    await task.result();
    expect(task.callsOf('commitSpec').map((c) => c.input.version)).toEqual([2]);
    expect(task.states().at(-1)).toBe('pr_ready');
  });
});
