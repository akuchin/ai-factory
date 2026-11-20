import { approveSpecSignal, prEventSignal, requestChangesSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario } from '../harness';

const scenario: Scenario = {
  name: 'task-happy-path',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: fakeTaskActivities({ pipeline: { specApproval: 'manual' } }),
  async drive({ signal, waitState }) {
    await waitState('spec_review');
    await signal(requestChangesSignal);
    await waitState('spec_review', 2);
    await signal(approveSpecSignal, { version: 2 });
    // Do not wait for the result first: with no timer, the time-skipping server skips to the timeout.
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
      seq.at(-1) === 'merged' &&
      (result as { merged?: boolean }).merged === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
