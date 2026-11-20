import { prEventSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario } from '../harness';

const specModes: unknown[] = [];

const scenario: Scenario = {
  name: 'task-pr-triage',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  patches: ['pr-triage'],
  activities: (states) => {
    specModes.length = 0;
    return fakeTaskActivities({
      pipeline: { specApproval: 'auto' },
      behaviors: {
        spec: (i) => {
          specModes.push(i.specMode);
          return { step: 'spec', outcome: 'succeeded', summary: 'ok', findings: [] };
        },
        triage: (_i, n) =>
          ({
            step: 'triage',
            outcome: 'succeeded',
            summary: 'ok',
            findings: [],
            prRoute: n === 1 ? 'code' : 'spec',
          }) as never,
      },
    })(states);
  },
  async drive({ signal, waitState }) {
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'review', reviewIds: [1] });
    await waitState('pr_ready', 2);
    await signal(prEventSignal, { kind: 'review', reviewIds: [2] });
    await waitState('pr_ready', 3);
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const r = result as { merged?: boolean; prRounds?: number };
    const ok =
      seq.filter((s) => s === 'pr_ready').length === 3 &&
      seq.at(-1) === 'merged' &&
      r.prRounds === 2 &&
      JSON.stringify(specModes) === JSON.stringify(['new', 'pr_feedback']);
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
