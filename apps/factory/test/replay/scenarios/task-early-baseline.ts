import { prEventSignal, retrySignal, stopSignal } from '../../../src/temporal/signals';
import { fakeTaskActivities, type Scenario, untilCancelled } from '../harness';

const passed = { result: 'passed' };

const scenario: Scenario = {
  name: 'task-early-baseline',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  patches: ['early-baseline-check'],
  activities: fakeTaskActivities({
    pipeline: { specApproval: 'auto', baselineCheck: true },
    activities: {
      runBaselineCheck: async (i: { early?: boolean }) => (i.early ? untilCancelled() : passed),
    },
  }),
  async drive({ signal, waitState }) {
    await waitState('coding');
    await signal(stopSignal);
    await waitState('stopped');
    await signal(retrySignal);
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states) {
    const seq = states.map((s) => `${s.state}/${s.step}`);
    const ok = seq.includes('stopped/baseline') && seq.at(-1)?.startsWith('merged');
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
