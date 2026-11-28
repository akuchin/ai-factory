import { approveSpecSignal, prEventSignal, resolveConflictSignal } from '../../../src/temporal/signals';
import { type EpicLog, fakeEpicActivities } from '../epic-harness';
import type { Scenario } from '../harness';

const log: EpicLog = { syncs: 0, merges: [], cleanups: 0 };

const scenario: Scenario = {
  name: 'epic-final-conflict',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  children: ['a', 'b'],
  activities: fakeEpicActivities({ log, finalConflict: false }),
  async drive({ signal, waitState }) {
    await waitState('spec_review');
    await signal(approveSpecSignal, { version: 1 });
    await waitState('pr_ready');
    await signal(resolveConflictSignal, { source: 'person' });
    await waitState('pr_ready', 2);
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    const ok =
      seq.filter((s) => s === 'pr_ready').length === 2 &&
      !seq.includes('epic_blocked') &&
      seq.at(-1) === 'merged' &&
      (result as { merged?: boolean }).merged === true &&
      log.syncs === 3 &&
      log.cleanups === 1;
    if (!ok)
      throw new Error(
        `The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}. Syncs: ${log.syncs}. Cleanups: ${log.cleanups}`,
      );
  },
};

export default scenario;
