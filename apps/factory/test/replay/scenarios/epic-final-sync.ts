import { approveSpecSignal, epicActionSignal, prEventSignal } from '../../../src/temporal/workflows';
import { type EpicLog, fakeEpicActivities } from '../epic-harness';
import type { Scenario } from '../harness';

const log: EpicLog = { syncs: 0, merges: [], cleanups: 0 };

const scenario: Scenario = {
  name: 'epic-final-sync',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  children: ['a', 'b'],
  activities: fakeEpicActivities({ log }),
  async drive({ signal, waitState }) {
    await waitState('spec_review');
    await signal(approveSpecSignal, { version: 1 });
    await waitState('epic_blocked');
    await signal(epicActionSignal, { action: 'retry_sync' });
    await waitState('pr_ready');
    await signal(prEventSignal, { kind: 'merged' });
  },
  verify(states, result) {
    const seq = states.map((s) => s.state);
    let at = -1;
    const inOrder = (['spec_review', 'stories_running', 'epic_blocked', 'pr_ready'] as const).every((s) => {
      at = seq.indexOf(s, at + 1);
      return at >= 0;
    });
    const ok =
      inOrder &&
      seq.at(-1) === 'merged' &&
      (result as { merged?: boolean }).merged === true &&
      log.syncs === 3 &&
      log.merges.join(',') === 'a,b' &&
      log.cleanups === 1;
    if (!ok)
      throw new Error(
        `The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}. Syncs: ${log.syncs}. Merges: ${log.merges.join(',')}. Cleanups: ${log.cleanups}`,
      );
  },
};

export default scenario;
