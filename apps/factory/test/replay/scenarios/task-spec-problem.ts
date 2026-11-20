import { approveSpecSignal, prEventSignal, resolveProblemSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario } from '../harness';

const specModes: unknown[] = [];
let thirdCodeInstruction: string | null | undefined;

const scenario: Scenario = {
  name: 'task-spec-problem',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: (states) => {
    specModes.length = 0;
    thirdCodeInstruction = undefined;
    return fakeTaskActivities({
      pipeline: { specApproval: 'manual' },
      behaviors: {
        spec: (i) => {
          specModes.push(i.specMode);
          return { step: 'spec', outcome: 'succeeded', summary: 'ok', findings: [] };
        },
        code: (i, n) => {
          if (n === 3) thirdCodeInstruction = i.instruction;
          return { step: 'code', outcome: n < 3 ? 'blocked' : 'succeeded', summary: 'x', findings: [] };
        },
      },
    })(states);
  },
  async drive({ signal, waitState }) {
    await waitState('spec_review');
    await signal(approveSpecSignal, { version: 1 });
    await waitState('needs_spec_change');
    await signal(resolveProblemSignal, { action: 'change_spec', instruction: 'Change the spec: drop the cache.' });
    await waitState('spec_review', 2);
    await signal(approveSpecSignal, { version: 2 });
    await waitState('needs_spec_change', 2);
    await signal(resolveProblemSignal, { action: 'continue', instruction: 'Continue with the file API.' });
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const first = seq.indexOf('needs_spec_change');
    const ok =
      seq.filter((s) => s === 'needs_spec_change').length === 2 &&
      seq.filter((s) => s === 'spec_review').length === 2 &&
      seq.indexOf('spec_review', first) > first &&
      seq.at(-1) === 'merged' &&
      JSON.stringify(specModes) === JSON.stringify(['new', 'problem']) &&
      (thirdCodeInstruction ?? '').includes('Continue with the file API.') &&
      (result as { merged?: boolean }).merged === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
