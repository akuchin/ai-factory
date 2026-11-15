/** Gate: a change of a protected file gives a blocking finding. */
import { describe, expect, it } from 'vitest';
import { blockingOf, startTask, useGateEnvironment } from './harness';

useGateEnvironment();

const pipeline = `version: 1
specApproval: auto
maxFixRounds: 1
steps:
  code: { agent: gate-git }
`;

describe('gate: protected files', () => {
  it.each(['.ai-factory/check.sh', '.ai-factory/gates/example.gate.ts', '.ai-factory/pipeline.yaml', '.github/workflows/ci.yml'])(
    'gives a blocking finding for a change of %s and opens no PR',
    async (path) => {
      // The agent changes the protected file in each run.
      const task = await startTask({ pipeline, gitEdits: (i) => ({ 'src/work.txt': `round ${i.round}\n`, [path]: `changed in round ${i.round}\n` }) });
      await task.waitState('failed');

      const codes = task.runs('code');
      expect(codes.length).toBeGreaterThan(0);
      const first = blockingOf(codes[0]!.result?.findings);
      expect(first.some((f) => `${f.title}\n${f.detail ?? ''}`.includes(path))).toBe(true);
      // The finding goes to the next code run, as a review finding does.
      expect(codes[1]!.input.findings.some((f: { detail?: string }) => (f.detail ?? '').includes(path))).toBe(true);
      // Review and QA do not start, and no PR opens.
      expect(task.runs('review')).toHaveLength(0);
      expect(task.runs('qa')).toHaveLength(0);
      expect(task.callsOf('openPullRequest')).toHaveLength(0);
      expect(task.states()).not.toContain('pr_ready');
    },
  );

  it('gives no finding for a change of a normal file (control)', async () => {
    const task = await startTask({ pipeline, gitEdits: () => ({ 'src/work.txt': 'done\n' }) });
    const result = await task.result();
    expect(blockingOf(task.runs('code')[0]!.result?.findings)).toEqual([]);
    expect(result.draft).toBe(false);
    expect(task.states().at(-1)).toBe('pr_ready');
  });
});
