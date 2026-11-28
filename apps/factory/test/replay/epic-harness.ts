import { Context } from '@temporalio/activity';
import type { EpicPlan, TaskState } from '@ai-factory/shared';
import type { StepResult } from '../../src/temporal/activities';
import { storyWorkflowId } from '../../src/temporal/epic';
import type { AnyStepInput } from '../helpers/step-types';
import { type FakeTaskOptions, fakeTaskActivities, type Scenario, type StateEntry } from './harness';

export interface EpicLog {
  syncs: number;
  merges: string[];
  cleanups: number;
}

export interface FakeEpicOptions extends FakeTaskOptions {
  epicTaskId?: number;
  log?: EpicLog;
  finalConflict?: boolean;
}

const story = (key: string, dependsOn: string[] = []) => ({
  key,
  title: key,
  body: '',
  acceptance: [],
  dependsOn,
  areas: [key],
});

export const EPIC_PLAN: EpicPlan = { stories: [story('a'), story('b', ['a'])] };

export function fakeEpicActivities(opts: FakeEpicOptions = {}): Scenario['activities'] {
  const epicTaskId = opts.epicTaskId ?? 1;
  const log = opts.log ?? { syncs: 0, merges: [], cleanups: 0 };
  return (states) => {
    const base = fakeTaskActivities({ ...opts, pipeline: { specApproval: 'manual', ...opts.pipeline } })(states);
    const baseLoadPipeline = base.loadPipeline as () => Promise<{ ok: true; pipeline: Record<string, unknown> }>;
    const baseRunAgentStep = base.runAgentStep as (i: AnyStepInput) => Promise<StepResult>;
    const specVersions: Record<number, number> = {};
    const nextVersion = (taskId: number) => {
      specVersions[taskId] = (specVersions[taskId] ?? 0) + 1;
      return specVersions[taskId];
    };
    const keyOf = new Map<number, string>();
    let storySeq = 0;
    let lastSyncAfterMerge = false;
    let finalConflictDone = opts.finalConflict === false;
    const merge = (i: { taskId: number }) => {
      log.merges.push(keyOf.get(i.taskId) ?? '');
      lastSyncAfterMerge = log.merges.length === EPIC_PLAN.stories.length;
      return { merged: true as const, note: 'merged' };
    };
    return {
      ...base,
      async recordState(s: StateEntry & { taskId: number }) {
        if (s.taskId === epicTaskId) states.push({ state: s.state as TaskState, step: s.step, round: s.round });
      },
      async loadPipeline() {
        const r = await baseLoadPipeline();
        return { ...r, pipeline: { ...r.pipeline, epic: { ...(r.pipeline.epic as object), autoSplit: true } } };
      },
      async runAgentStep(input: AnyStepInput) {
        if (input.step.role === 'plan') {
          const n = EPIC_PLAN.stories.length;
          const ok: StepResult = { step: input.step.name, outcome: 'succeeded', summary: 'ok', findings: [] };
          const version = nextVersion(input.taskId);
          return { ...ok, specVersion: version, mermaidErrors: 0, openQuestions: null, planStories: n } as StepResult;
        }
        const r = await baseRunAgentStep(input);
        if (input.step.role === 'spec' && r.outcome === 'succeeded')
          return { ...r, specVersion: nextVersion(input.taskId) };
        return r;
      },
      async makeEpic() {},
      async startEpic() {
        const epicWorkflowId = Context.current().info.workflowExecution?.workflowId ?? '';
        return {
          plan: EPIC_PLAN,
          stories: EPIC_PLAN.stories.map((s) => {
            const taskId = epicTaskId + 100 + ++storySeq;
            keyOf.set(taskId, s.key);
            return { key: s.key, taskId, workflowId: storyWorkflowId(epicWorkflowId, s.key) };
          }),
        };
      },
      async syncEpic() {
        log.syncs++;
        if (lastSyncAfterMerge && !finalConflictDone) {
          finalConflictDone = true;
          return { result: 'conflict', note: 'main has a conflict', repos: [], findings: [] };
        }
        return { result: 'merged', note: 'merged', repos: [], findings: [] };
      },
      async mergeStory(i: { taskId: number }) {
        return merge(i);
      },
      async mergeStoryBranch(i: { taskId: number }) {
        return merge(i);
      },
      async openEpicPr() {
        return { note: 'final PR' };
      },
      async cleanupEpic() {
        log.cleanups++;
      },
      async createFixStory() {
        throw new Error('The scenario has no fix story.');
      },
      async createSyncStory() {
        throw new Error('The scenario has no sync story.');
      },
      async skipStory() {},
    } as unknown as Record<string, (...args: never[]) => unknown>;
  };
}
