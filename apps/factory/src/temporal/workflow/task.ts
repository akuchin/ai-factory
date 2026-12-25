import { patched, setHandler } from '@temporalio/workflow';
import type { ResolvedPipeline } from '@ai-factory/shared';
import { resolveProblemSignal } from '../signals';
import type { SpecMode } from '../activities';
import { startEarlyBaseline } from './baseline-gate';
import { codeStep } from './code-loop';
import { runEpic } from './epic';
import { act, EARLY_BASELINE_PATCH, gitAct, WITH_SELECTION_PATCH } from './options';
import { prRoundsStep } from './pr-rounds';
import { publishStep } from './publication';
import { cancelled, createRuntime, guarded, loadTaskPipeline, runPlan, setState, TaskCancelled } from './runtime';
import { specStage } from './spec-stage';
import type { Cycle, Decision, StepContext, TaskNext } from './task-steps';
import type { TaskWorkflowInput, TaskWorkflowResult } from './task-types';

async function specStep(ctx: StepContext, mode: SpecMode, cycle: Cycle): Promise<TaskNext> {
  const { w } = ctx;
  const { version, by, user, repos } = await specStage(w, { pipeline: ctx.specPipeline, mode });
  await guarded(w, 'spec', () =>
    gitAct.commitSpec({
      taskId: w.taskId,
      version,
      by,
      user,
      ...(patched(WITH_SELECTION_PATCH) && repos ? { repos } : {}),
    }),
  );
  return { step: 'code', cycle };
}

function runStep(ctx: StepContext, next: Exclude<TaskNext, { step: 'done' }>): Promise<TaskNext> {
  switch (next.step) {
    case 'spec':
      return specStep(ctx, next.mode, next.cycle);
    case 'code':
      return codeStep(ctx, next.cycle, next.start);
    case 'publish':
      return publishStep(ctx, next.cycle, next.push);
    case 'pr_rounds':
      return prRoundsStep(ctx, next.cycle, next.pr);
  }
}

async function runSteps(ctx: StepContext, first: TaskNext): Promise<TaskWorkflowResult> {
  for (let next = first; ; next = await runStep(ctx, next)) {
    if (next.step === 'done') return next.result;
  }
}

export async function taskWorkflow(input: TaskWorkflowInput): Promise<TaskWorkflowResult> {
  const w = createRuntime(input.taskId);
  let decision: Decision | null = null;
  setHandler(resolveProblemSignal, (d) => {
    if (w.rt.current.state === 'needs_spec_change') decision = d;
  });
  const peek = () => decision;
  const clear = () => {
    decision = null;
  };

  try {
    await setState(w, 'queued', null);
    const pipeline = await loadTaskPipeline(w);
    const specPipeline: ResolvedPipeline = input.story
      ? { ...pipeline, specApproval: pipeline.epic.storySpecApproval }
      : pipeline;

    if (pipeline.epic.autoSplit && !input.story) {
      const split = await runPlan(w, pipeline.plan, 'split');
      if (split.planStories > 1) {
        await guarded(w, 'plan', () => act.makeEpic({ taskId: input.taskId }));
        const r = await runEpic(w, input.taskId, pipeline, split);
        return {
          draft: false,
          rounds: 0,
          openFindings: 0,
          merged: r.merged,
          ...(r.cancelled ? { cancelled: true } : {}),
        };
      }
    }

    const cycle: Cycle = {
      specChanges: 0,
      instruction: null,
      reviewPending: false,
      mergeConflict: null,
      conflictRounds: 0,
      syncFirst: false,
      pushReplies: false,
      checkedTips: {},
      baselineDone: false,
    };
    const earlyBaseline = pipeline.baselineCheck && patched(EARLY_BASELINE_PATCH);
    if (earlyBaseline && !w.rt.stopRequested && !w.rt.cancelRequested) startEarlyBaseline(w, pipeline);
    return await runSteps(
      { w, input, pipeline, specPipeline, decision: { peek, clear }, earlyBaseline },
      { step: 'spec', mode: 'new', cycle },
    );
  } catch (err) {
    w.rt.early?.scope.cancel();
    if (!(err instanceof TaskCancelled)) throw err;
    await w.rt.early?.done;
    await cancelled(w);
    return { draft: false, rounds: w.rt.round, openFindings: 0, cancelled: true };
  }
}
