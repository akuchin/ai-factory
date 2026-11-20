import { cancelSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario, untilCancelled } from '../harness';

const scenario: Scenario = {
  name: 'task-cancel',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: fakeTaskActivities({
    pipeline: { specApproval: 'auto' },
    behaviors: { code: () => untilCancelled() },
  }),
  async drive({ signal, waitState }) {
    await waitState('coding');
    // The activity must have started, or the cancel finds no running step.
    await new Promise((r) => setTimeout(r, 300));
    await signal(cancelSignal);
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const ok =
      seq.at(-1) === 'cancelled' &&
      states.at(-1)?.step === 'code' &&
      !seq.includes('reviewing') &&
      !seq.includes('pr_ready') &&
      (result as { cancelled?: boolean }).cancelled === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
