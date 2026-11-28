import { approveSpecSignal, prEventSignal, requestChangesSignal } from '../../../src/temporal/signals';
import { fakeTaskActivities, type Scenario } from '../harness';

let syncs = 0;

const scenario: Scenario = {
  name: 'task-happy-path',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: fakeTaskActivities({
    pipeline: { specApproval: 'manual', check: { script: 'true', source: '.ai-factory/check.sh', maxSeconds: 60 } },
    behaviors: {
      code: () => ({
        step: 'code',
        outcome: 'succeeded',
        summary: 'ok',
        findings: [],
        tips: { 'test/demo': 'a'.repeat(40) },
      }),
    },
    activities: {
      async syncTaskBranch() {
        syncs++;
        return {
          result: 'merged',
          note: 'Merged main with no conflict. The check passed.',
          check: { passed: true, findings: [] },
          repos: [{ repo: 'test/demo', baseBranch: 'main', baseSha: 'b'.repeat(40), conflictFiles: [] }],
          tips: { 'test/demo': 'c'.repeat(40) },
        };
      },
    },
  }),
  async drive({ signal, waitState }) {
    await waitState('spec_review');
    await signal(requestChangesSignal);
    await waitState('spec_review', 2);
    await signal(approveSpecSignal, { version: 2 });
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const second = seq.indexOf('spec_review', seq.indexOf('spec_review') + 1);
    const ok =
      second > 0 &&
      seq.filter((s) => s === 'spec_review').length === 2 &&
      (['coding', 'reviewing', 'pr_ready'] as const).every((s) => seq.indexOf(s) > second) &&
      syncs === 1 &&
      seq.at(-1) === 'merged' &&
      (result as { merged?: boolean }).merged === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
