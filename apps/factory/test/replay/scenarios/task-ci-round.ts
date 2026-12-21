import { prEventSignal } from '../../../src/temporal/signals';
import { fakeTaskActivities, type Scenario } from '../harness';

const failed = { kind: 'checks', headSha: 'a'.repeat(40), result: 'failed', names: ['build'] } as const;
const passed = { kind: 'checks', headSha: 'b'.repeat(40), result: 'passed', names: [] } as const;
let rounds = 0;

const scenario: Scenario = {
  name: 'task-ci-round',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  activities: (states) => {
    rounds = 0;
    return fakeTaskActivities({
      pipeline: { specApproval: 'auto', prChecks: 'auto', maxCiRounds: 2 },
      activities: {
        async startCiRound() {
          rounds++;
          return { started: true, names: ['build'] };
        },
        async hasNoPrChecks() {
          return false;
        },
        async setPrChecksMark() {},
      },
    })(states);
  },
  async drive({ signal, waitState }) {
    await waitState('pr_checks');
    await signal(prEventSignal, failed);
    await waitState('pr_checks', 2);
    await signal(prEventSignal, passed);
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const r = result as { merged?: boolean; prRounds?: number };
    const ok = seq.at(-1) === 'merged' && r.prRounds === 1 && rounds === 1 && seq.includes('pr_checks');
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
