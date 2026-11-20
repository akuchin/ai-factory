import { prEventSignal } from '../../../src/temporal/workflows';
import type { SyncTaskResult } from '../../../src/temporal/sync';
import { fakeTaskActivities, type Scenario } from '../harness';

const repos = (conflictFiles: string[]) => [
  { repo: 'test/demo', baseBranch: 'main', baseSha: 'c'.repeat(40), conflictFiles },
];
const syncs: SyncTaskResult[] = [
  { result: 'up_to_date', note: 'The base branch has no new commits.', check: null, repos: repos([]) },
  { result: 'conflict', note: 'conflict with main in a.txt.', check: null, repos: repos(['a.txt']) },
  { result: 'merged', note: 'Merged main with no conflict.', check: null, repos: repos([]) },
  { result: 'merged', note: 'Merged main with no conflict.', check: null, repos: repos([]) },
  { result: 'merged', note: 'Merged main with no conflict.', check: null, repos: repos([]) },
];
let sync = 0;
let saved = 0;

/** Round 1: a conflict before the triage and the route "code". Round 2: a clean merge and the route "reply". */
const scenario: Scenario = {
  name: 'task-pr-round-sync',
  workflow: 'taskWorkflow',
  input: { taskId: 1 },
  patches: ['pr-round-sync'],
  activities: (states) => {
    sync = 0;
    saved = 0;
    return fakeTaskActivities({
      pipeline: { specApproval: 'auto' },
      behaviors: {
        triage: (_i, n) =>
          ({
            step: 'triage',
            outcome: 'succeeded',
            summary: 'ok',
            findings: [],
            prRoute: n === 1 ? 'code' : 'reply',
          }) as never,
      },
      activities: {
        async startPrRound() {
          return { reviewers: ['alice'], comments: 1, override: null, conflictMark: true };
        },
        async syncTaskBranch() {
          return syncs[sync++] ?? syncs[0];
        },
        async savePrRoundSync() {
          saved++;
        },
        async finishConflictRound() {},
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
    const ok = seq.at(-1) === 'merged' && r.prRounds === 2 && saved === 2 && sync === 5;
    if (!ok) throw new Error(`The scenario ${scenario.name} did not run as planned. States: ${seq.join(', ')}`);
  },
};

export default scenario;
