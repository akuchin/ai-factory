import {
  getExternalWorkflowHandle,
  ParentClosePolicy,
  patched,
  setHandler,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import { type ApprovalUser, type EpicPlan, readyStories, type ResolvedPipeline } from '@ai-factory/shared';
import { type EpicActionMessage, cancelSignal, epicActionSignal } from '../signals';
import { errorText } from '../error-text';
import type { SpecRun } from '../step-roles';
import { followPr, nextPrRound } from './follow-pr';
import { act, EPIC_FINAL_SYNC_PATCH } from './options';
import {
  cancelled,
  createRuntime,
  guarded,
  loadTaskPipeline,
  type Runtime,
  setState,
  TaskCancelled,
  waitFor,
} from './runtime';
import { specStage } from './spec-stage';
import type { TaskWorkflowInput, TaskWorkflowResult, taskWorkflow } from './task';

interface EpicWorkflowResult {
  merged: boolean;
  cancelled?: boolean;
  stories: number;
}

interface StoryRef {
  key: string;
  taskId: number;
  workflowId: string;
}

interface EpicState {
  w: Runtime;
  taskId: number;
  pipeline: ResolvedPipeline;
  planPipeline: ResolvedPipeline;
  refs: Map<string, StoryRef>;
  running: Set<string>;
  finished: { key: string; result: TaskWorkflowResult | null; error: string | null }[];
  plan: EpicPlan;
  action: EpicActionMessage | null;
  done: Set<string>;
  startedKeys: Set<string>;
  blocked: Map<string, string>;
  syncNeeded: boolean;
  syncStories: number;
  lastNote: string;
}

// TypeScript narrows the field to null in the callers: the signal handler sets it.
const takeAction = (st: EpicState) => st.action;

/**
 * An epic: the plan step and its review, then the stories as child workflows on the epic branch, then one PR from
 * the epic branch to the default branch. See "Epics" in docs/DECISIONS.md.
 */
export async function epicWorkflow(input: TaskWorkflowInput): Promise<EpicWorkflowResult> {
  const w = createRuntime(input.taskId);
  try {
    await setState(w, 'queued', null);
    const pipeline = await loadTaskPipeline(w);
    return await runEpic(w, input.taskId, pipeline, null);
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    await cancelled(w);
    return { merged: false, cancelled: true, stories: 0 };
  }
}

async function launch(st: EpicState, key: string): Promise<void> {
  const ref = st.refs.get(key);
  if (!ref) throw new Error(`The story ${key} has no task.`);
  st.running.add(key);
  // The name, not the function: task.ts imports this file for the auto split.
  const child = await startChild<typeof taskWorkflow>('taskWorkflow', {
    workflowId: ref.workflowId,
    args: [{ taskId: ref.taskId, story: true }],
    // A person can cancel the epic and keep the stories, or the other way round. The epic signals a cancel itself.
    parentClosePolicy: ParentClosePolicy.ABANDON,
    // "restart" starts a new workflow of a story that ended.
    workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
  });
  child.result().then(
    (result) => st.finished.push({ key, result, error: null }),
    (err) => st.finished.push({ key, result: null, error: errorText(err) }),
  );
}

/** Until the story merges. A story that ends with no merge waits for "restart" or "skip". */
async function runStory(st: EpicState, key: string, note: string): Promise<'merged' | 'skipped'> {
  const { w } = st;
  await launch(st, key);
  await setState(w, 'stories_running', 'pr', { note });
  for (;;) {
    await waitFor(w, () => st.finished.length > 0 || st.action !== null);
    const f = st.finished.shift();
    if (f) {
      st.running.delete(f.key);
      if (f.result?.merged) return 'merged';
      await setState(w, 'epic_blocked', f.key, { error: storyEndText(f.key, f.result, f.error) });
    }
    const a = takeAction(st);
    st.action = null;
    if (a?.action === 'restart' && a.key === key && !st.running.has(key)) {
      await launch(st, key);
      await setState(w, 'stories_running', 'pr', { note });
    } else if (a?.action === 'skip' && a.key === key && !st.running.has(key)) {
      return 'skipped';
    }
  }
}

async function applyPlan(st: EpicState, version: number, user: ApprovalUser | null) {
  const started = await guarded(st.w, 'epic', () => act.startEpic({ taskId: st.taskId, version, user }));
  st.plan = started.plan;
  for (const s of started.stories) st.refs.set(s.key, s);
}

/** The action of a person on a story, on the sync, or on the plan. */
async function applyAction(st: EpicState, a: EpicActionMessage | null): Promise<void> {
  const { w, taskId, blocked, running, done, startedKeys, refs } = st;
  if (a?.action === 'skip' && refs.has(a.key) && !running.has(a.key) && !done.has(a.key)) {
    const ref = refs.get(a.key);
    if (ref) await act.skipStory({ taskId: ref.taskId, skipped: true });
    done.add(a.key);
    startedKeys.add(a.key);
    blocked.delete(a.key);
  } else if (a?.action === 'restart' && blocked.has(a.key) && !running.has(a.key)) {
    blocked.delete(a.key);
    startedKeys.add(a.key);
    await launch(st, a.key);
  } else if (a?.action === 'retry_sync' && blocked.has('sync')) {
    blocked.delete('sync');
    st.syncNeeded = true;
  } else if (a?.action === 'resolve_sync' && blocked.has('sync')) {
    blocked.delete('sync');
    st.syncStories++;
    const ref = await guarded(w, 'sync', () => act.createSyncStory({ taskId, n: st.syncStories }));
    refs.set(ref.key, ref);
    startedKeys.add(ref.key);
    await launch(st, ref.key);
  } else if (a?.action === 'replan') {
    const { version, user } = await specStage(w, {
      pipeline: st.planPipeline,
      mode: 'replan',
      step: st.pipeline.plan,
      instruction: a.instruction || null,
    });
    await applyPlan(st, version, user);
    for (const key of [...blocked.keys()]) if (key !== 'sync' && !refs.has(key)) blocked.delete(key);
    st.lastNote = '';
  }
}

async function syncEpicBranch(st: EpicState): Promise<void> {
  const s = await guarded(st.w, 'sync', () => act.syncEpic({ taskId: st.taskId }));
  if (s.conflict) {
    st.blocked.set('sync', `The sync of the epic branch with the default branch has a conflict: ${s.conflict}`);
  }
}

/** One pass of the story loop after the action. */
async function scheduleStories(st: EpicState): Promise<'break' | 'continue' | 'wait'> {
  const { w, plan, done, running, blocked } = st;
  const total = plan.stories.length;
  // The final PR goes to the default branch: the epic branch takes its new commits first.
  if (plan.stories.every((s) => done.has(s.key)) && running.size === 0 && !blocked.has('sync')) {
    if (!st.syncNeeded || !patched(EPIC_FINAL_SYNC_PATCH)) return 'break';
    st.syncNeeded = false;
    await syncEpicBranch(st);
    if (!blocked.has('sync')) return 'break';
  }

  const ready = blocked.has('sync')
    ? []
    : readyStories(plan, {
        done,
        started: st.startedKeys,
        running,
        max: st.pipeline.epic.maxParallelStories,
      });
  if (ready.length && st.syncNeeded) {
    st.syncNeeded = false;
    await syncEpicBranch(st);
    if (blocked.has('sync')) return 'continue';
  }
  for (const s of ready) {
    st.startedKeys.add(s.key);
    await launch(st, s.key);
  }

  const merged = plan.stories.filter((s) => done.has(s.key)).length;
  const runningText = [...running].join(', ') || 'none';
  if (blocked.size) {
    const error = [...blocked.values()].join('\n');
    if (st.lastNote !== `blocked:${error}`) {
      st.lastNote = `blocked:${error}`;
      await setState(w, 'epic_blocked', [...blocked.keys()][0] ?? null, { error });
    }
  } else if (running.size === 0) {
    // Each story that did not start waits for a story that is not done. This happens only after a "replan"
    // that removed a dependency of a running story.
    blocked.set('plan', 'No story can start: each remaining story depends on a story that is not in the plan.');
    return 'continue';
  } else {
    const note = `${merged}/${total} stories merged. Running: ${runningText}.`;
    if (st.lastNote !== note) {
      st.lastNote = note;
      await setState(w, 'stories_running', null, { note });
    }
  }
  return 'wait';
}

async function runStories(st: EpicState): Promise<void> {
  const { w, running, done, blocked } = st;
  for (;;) {
    for (let f = st.finished.shift(); f; f = st.finished.shift()) {
      running.delete(f.key);
      if (f.result?.merged) {
        done.add(f.key);
        blocked.delete(f.key);
        st.syncNeeded = true;
      } else {
        blocked.set(f.key, storyEndText(f.key, f.result, f.error));
      }
    }

    const a = takeAction(st);
    st.action = null;
    await applyAction(st, a);

    const next = await scheduleStories(st);
    if (next === 'break') return;
    if (next === 'wait') await waitFor(w, () => st.finished.length > 0 || st.action !== null);
  }
}

/** The final PR of the epic and its PR rounds. A review of the PR starts a fix story. */
async function runFinalPr(st: EpicState): Promise<EpicWorkflowResult> {
  const { w, taskId, pipeline } = st;
  const { rt } = w;
  for (;;) {
    const pr = await guarded(w, 'pr', () => act.openEpicPr({ taskId, prRound: rt.prRound }));
    const next = await followPr(w, pipeline, pr.note, pr.ended ? { kind: pr.ended } : null);
    if ('end' in next) {
      if (next.end === 'merged') await act.cleanupEpic({ taskId });
      return { merged: next.end === 'merged', stories: st.plan.stories.length };
    }
    // An epic waits with no conflict round, so this does not occur.
    if ('conflict' in next) continue;
    await nextPrRound(w, pipeline, next.reviewIds);
    const prRound = rt.prRound;
    const reviewIds = next.reviewIds;
    await guarded(w, 'pr', () => act.startPrRound({ taskId, prRound, reviewIds }));
    const sync = patched(EPIC_FINAL_SYNC_PATCH) ? await guarded(w, 'sync', () => act.syncEpic({ taskId })) : null;
    const fix = await guarded(w, 'pr', () => act.createFixStory({ taskId, prRound, conflict: sync?.conflict ?? null }));
    st.refs.set(fix.key, fix);
    await runStory(st, fix.key, `PR round ${prRound}: the story ${fix.key} fixes the review of the final PR.`);
  }
}

/** `first`: the plan run of the split check of a task. null: the epic starts with a new plan run. */
export async function runEpic(
  w: Runtime,
  taskId: number,
  pipeline: ResolvedPipeline,
  first: SpecRun | null,
): Promise<EpicWorkflowResult> {
  const st: EpicState = {
    w,
    taskId,
    pipeline,
    planPipeline: { ...pipeline, specApproval: 'manual' },
    refs: new Map(),
    running: new Set(),
    finished: [],
    plan: { stories: [] },
    action: null,
    done: new Set(),
    startedKeys: new Set(),
    blocked: new Map(),
    syncNeeded: false,
    syncStories: 0,
    lastNote: '',
  };
  setHandler(epicActionSignal, (a) => {
    if (w.rt.current.state === 'epic_blocked' || w.rt.current.state === 'stories_running') st.action = a;
  });

  try {
    const firstPlan = await specStage(w, { pipeline: st.planPipeline, mode: 'new', step: pipeline.plan, first });
    await applyPlan(st, firstPlan.version, firstPlan.user);
    await runStories(st);
    return await runFinalPr(st);
  } catch (err) {
    if (!(err instanceof TaskCancelled)) throw err;
    for (const key of st.running) {
      const ref = st.refs.get(key);
      if (!ref) continue;
      await getExternalWorkflowHandle(ref.workflowId)
        .signal(cancelSignal)
        .catch(() => undefined);
    }
    await cancelled(w);
    return { merged: false, cancelled: true, stories: st.plan.stories.length };
  }
}

function storyEndText(key: string, result: TaskWorkflowResult | null, error: string | null): string {
  if (error) return `The story ${key} stopped with an error: ${error}`;
  if (result?.cancelled) return `The story ${key} is cancelled. Select "Restart", "Skip", or "Replan".`;
  return `The PR of the story ${key} is closed with no merge. Select "Restart", "Skip", or "Replan".`;
}
