import { prEventSignal, retrySignal, stopSignal } from '../../../src/temporal/workflows';
import { fakeTaskActivities, type Scenario, untilCancelled } from '../harness';

const scenario: Scenario = {
  name: 'task-fail-retry',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: fakeTaskActivities({
    pipeline: { specApproval: 'auto' },
    behaviors: {
      code: (_i, n) => ({ step: 'code', outcome: n === 1 ? 'failed' : 'succeeded', summary: 'x', findings: [] }),
      review: (_i, n) =>
        n === 1 ? untilCancelled() : { step: 'review', outcome: 'succeeded', summary: 'ok', findings: [] },
    },
  }),
  async drive({ signal, waitState }) {
    await waitState('failed');
    await signal(retrySignal);
    await waitState('reviewing');
    // The activity must have started, or the stop finds no running step.
    await new Promise((r) => setTimeout(r, 300));
    await signal(stopSignal);
    await waitState('stopped');
    await signal(retrySignal);
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const at = (s: string, from: number) => seq.indexOf(s as never, from);
    const failed = at('failed', 0);
    const coding = at('coding', failed);
    const stopped = at('stopped', coding);
    const ok =
      failed > 0 &&
      states[failed]?.step === 'code' &&
      coding > failed &&
      stopped > coding &&
      at('reviewing', stopped) > stopped &&
      seq.at(-1) === 'merged' &&
      (result as { merged?: boolean }).merged === true;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
