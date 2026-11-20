import { approveSpecSignal, prEventSignal, requestChangesSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario } from '../harness';

const translated: number[] = [];

const scenario: Scenario = {
  name: 'task-spec-translation',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  patches: ['spec-translation'],
  activities: (states) => {
    translated.length = 0;
    return fakeTaskActivities({
      pipeline: { specApproval: 'manual' },
      activities: {
        async translateSpec(i: { version: number }) {
          translated.push(i.version);
          // The workflow ignores this error: the review continues.
          if (i.version === 2) throw new Error('translation failed');
          return { ok: true };
        },
      },
    })(states);
  },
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
    const ok =
      translated.join() === '1,2' && seq.at(-1) === 'merged' && (result as { merged?: boolean }).merged === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
