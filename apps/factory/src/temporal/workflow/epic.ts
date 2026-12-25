import {
  getExternalWorkflowHandle,
  ParentClosePolicy,
  setHandler,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import type { EpicSyncResult } from '../epic';
import {
  type ApprovalUser,
  type EpicPlan,
  readyStories,
  type ResolvedPipeline,
  type SpecApprovalKind,
} from '@ai-factory/shared';
import { type EpicActionMessage, cancelSignal, epicActionSignal } from '../signals';
import { errorText } from '../error-text';
import type { SpecRun } from '../step-roles';
import { followPr, nextPrRound, startCiRound } from './follow-pr';
import { act, gitAct } from './options';
import {
  cancelled,
  createRuntime,
  guarded,
  loadTaskPipeline,
  type Runtime,
  setState,
  syncEpicActivity,
  TaskCancelled,
  waitFor,
  withSetupRetry,
} from './runtime';
import { specStage } from './spec-stage';
import type { TaskWorkflowInput, TaskWorkflowResult } from './task-types';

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
  syncProblem: EpicSyncResult | null;
  lastNote: string;
}

const takeAction = (st: EpicState) => st.action;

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
  // why: The name, not the function: task.ts imports this file for the auto split.
  const child = await startChild<(input: TaskWorkflowInput) => Promise<TaskWorkflowResult>>('taskWorkflow', {
    workflowId: ref.workflowId,
    args: [{ taskId: ref.taskId, story: true }],
    parentClosePolicy: ParentClosePolicy.ABANDON,
    workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
  });
  child.result().then(
    (result) => st.finished.push({ key, result, error: null }),
    (err) => st.finished.push({ key, result: null, error: errorText(err) }),
  );
}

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

async function applyPlan(st: EpicState, version: number, user: ApprovalUser | null, by: SpecApprovalKind) {
  const started = await guarded(st.w, 'epic', () => gitAct.startEpic({ taskId: st.taskId, version, user, by }));
  st.plan = started.plan;
  for (const s of started.stories) st.refs.set(s.key, s);
}

async function applyAction(st: EpicState, a: EpicActionMessage | null): Promise<void> {
  const { w, taskId, blocked, running, done, startedKeys, refs } = st;
  if (a?.action === 'skip' && refs.has(a.key) && !running.has(a.key) && !done.has(a.key)) {
    const ref = refs.get(a.key);
    if (ref) {
      await guarded(w, 'epic', () => act.skipStory({ taskId: ref.taskId, skipped: true }));
      if (w.rt.current.state === 'failed') st.lastNote = '';
    }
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
    const ref = await guarded(w, 'sync', () =>
      act.createSyncStory({
        taskId,
        n: st.syncStories,
        problem: st.syncProblem,
      }),
    );
    refs.set(ref.key, ref);
    startedKeys.add(ref.key);
    await launch(st, ref.key);
  } else if (a?.action === 'replan') {
    const { version, user, by } = await specStage(w, {
      pipeline: st.planPipeline,
      mode: 'replan',
      step: st.pipeline.plan,
      instruction: a.instruction || null,
    });
    await applyPlan(st, version, user, by);
    for (const key of [...blocked.keys()]) if (key !== 'sync' && !refs.has(key)) blocked.delete(key);
    st.lastNote = '';
  }
}

const SYNC_PROBLEMS = ['conflict', 'check_failed'];

async function runEpicSync(st: EpicState): Promise<EpicSyncResult> {
  const { w, taskId, pipeline } = st;
  return guarded(w, 'sync', () =>
    withSetupRetry(w, () =>
      syncEpicActivity(
        pipeline.prepare,
        pipeline.check,
      )({
        taskId,
        step: pipeline.code,
        check: pipeline.check,
        round: w.rt.round,
        prRound: w.rt.prRound,
      }),
    ),
  );
}

function syncProblemText(s: EpicSyncResult): string {
  if (s.result === 'conflict') return `The sync of the epic branch with the default branch has a conflict: ${s.note}`;
  const titles = s.findings.map((f) => `${f.title}${f.detail ? `: ${f.detail}` : ''}`).join('\n');
  return `The check of the epic branch after the merge of the default branch failed. ${s.note}${titles ? `\n${titles}` : ''}`;
}

async function syncEpicBranch(st: EpicState): Promise<EpicSyncResult> {
  const s = await runEpicSync(st);
  if (SYNC_PROBLEMS.includes(s.result)) {
    st.blocked.set('sync', syncProblemText(s));
    st.syncProblem = s;
  }
  return s;
}

async function scheduleStories(st: EpicState): Promise<'break' | 'continue' | 'wait'> {
  const { w, plan, done, running, blocked } = st;
  const total = plan.stories.length;
  if (plan.stories.every((s) => done.has(s.key)) && running.size === 0 && !blocked.has('sync')) {
    if (!st.syncNeeded) return 'break';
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
    // why: Each story that did not start waits for a story that is not done. This happens only after a "replan"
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

async function finalSync(st: EpicState): Promise<void> {
  const { w, blocked, refs } = st;
  for (;;) {
    const s = await syncEpicBranch(st);
    if (!blocked.has('sync')) return;
    st.action = null;
    await setState(w, 'epic_blocked', 'sync', { error: syncProblemText(s) });
    await waitFor(w, () => st.action?.action === 'retry_sync' || st.action?.action === 'resolve_sync');
    const action = takeAction(st)?.action;
    st.action = null;
    blocked.delete('sync');
    if (action === 'retry_sync') continue;
    st.syncStories++;
    const ref = await guarded(w, 'sync', () =>
      act.createSyncStory({
        taskId: st.taskId,
        n: st.syncStories,
        problem: st.syncProblem,
      }),
    );
    refs.set(ref.key, ref);
    st.startedKeys.add(ref.key);
    await runStory(st, ref.key, `The story ${ref.key} merges the default branch into the epic branch.`);
    return;
  }
}

async function runFinalPr(st: EpicState): Promise<EpicWorkflowResult> {
  const { w, taskId, pipeline } = st;
  const { rt } = w;
  let waiting = false;
  for (;;) {
    const pr = waiting
      ? { note: '', ended: undefined }
      : await guarded(w, 'pr', () => gitAct.openEpicPr({ taskId, prRound: rt.prRound }));
    const next = await followPr(w, pipeline, pr.note, pr.ended ? { kind: pr.ended } : null, true, waiting);
    waiting = false;
    if ('end' in next) {
      if (next.end === 'merged') {
        await guarded(w, 'pr', () => act.cleanupEpic({ taskId }));
        if (rt.current.state === 'failed') await setState(w, 'merged', null, { note: 'The PR is merged.' });
      }
      return { merged: next.end === 'merged', stories: st.plan.stories.length };
    }
    if ('conflict' in next) {
      await finalSync(st);
      continue;
    }
    const ci = 'ci' in next;
    if ('ci' in next) {
      if (!(await startCiRound(w, next.ci.names))) {
        waiting = true;
        continue;
      }
    } else {
      await nextPrRound(w, pipeline, next.reviewIds);
      const reviewIds = next.reviewIds;
      const round = rt.prRound;
      await guarded(w, 'pr', () => act.startPrRound({ taskId, prRound: round, reviewIds }));
    }
    const prRound = rt.prRound;
    const sync = await runEpicSync(st);
    const problem = SYNC_PROBLEMS.includes(sync.result) ? syncProblemText(sync) : null;
    const fix = await guarded(w, 'pr', () =>
      act.createFixStory({ taskId, prRound, conflict: problem, ...(ci ? { ci } : {}) }),
    );
    st.refs.set(fix.key, fix);
    const what = ci ? 'the CI checks' : 'the review';
    await runStory(st, fix.key, `PR round ${prRound}: the story ${fix.key} fixes ${what} of the final PR.`);
  }
}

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
    planPipeline: { ...pipeline, specApproval: pipeline.epic.planApproval },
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
    syncProblem: null,
    lastNote: '',
  };
  setHandler(epicActionSignal, (a) => {
    if (w.rt.current.state === 'epic_blocked' || w.rt.current.state === 'stories_running') st.action = a;
  });

  try {
    const firstPlan = await specStage(w, { pipeline: st.planPipeline, mode: 'new', step: pipeline.plan, first });
    await applyPlan(st, firstPlan.version, firstPlan.user, firstPlan.by);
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
