import { CancellationScope } from '@temporalio/workflow';
import type { ResolvedPipeline } from '@ai-factory/shared';
import type { BaselineCheckResult } from '../baseline-check';
import { errorText } from '../error-text';
import {
  baselineActivity,
  earlyBaselineActivity,
  failUntilRetry,
  guarded,
  type Runtime,
  setState,
  TaskCancelled,
  waitRetry,
  withSetupRetry,
} from './runtime';

interface GateContext {
  w: Runtime;
  pipeline: ResolvedPipeline;
  earlyBaseline: boolean;
}

function baselineStopText(r: BaselineCheckResult): string {
  const sha = r.baseSha.slice(0, 7);
  const titles = r.findings.slice(0, 10).map((f) => `- ${f.title}`);
  const tail = r.logTail.slice(-20);
  return [
    `The check fails on the base branch before any change of the agent. Base: ${r.baseBranch} (${sha}).`,
    ...(titles.length ? ['Findings:', ...titles] : []),
    ...(tail.length ? ['Last log lines:', ...tail] : []),
    '"Retry" runs the check on the base branch again.',
  ].join('\n');
}

export function startEarlyBaseline(w: Runtime, pipeline: ResolvedPipeline): void {
  const scope = new CancellationScope();
  const ignore = () => undefined;
  // why: The gate before the code step makes the decision, so an error of this call does not fail the task.
  const done = scope
    .run(() => earlyBaselineActivity(pipeline.prepare, pipeline.check)({ taskId: w.taskId, force: false, early: true }))
    .then(ignore, ignore);
  w.rt.early = { scope, done };
}

async function gateCall({ w, pipeline }: GateContext, force: boolean): Promise<BaselineCheckResult> {
  const scope = new CancellationScope();
  w.rt.running = scope;
  try {
    return await scope.run(() =>
      withSetupRetry(w, () => baselineActivity(pipeline.prepare, pipeline.check)({ taskId: w.taskId, force })),
    );
  } finally {
    w.rt.running = null;
  }
}

async function stoppableGate(ctx: GateContext): Promise<void> {
  const { w } = ctx;
  const resume = async () => {
    await waitRetry(w);
    await setState(w, 'coding', 'baseline');
  };
  await w.rt.early?.done;
  let force = false;
  for (;;) {
    if (w.rt.cancelRequested) throw new TaskCancelled();
    if (w.rt.stopRequested) {
      await setState(w, 'stopped', 'baseline', { error: 'Stopped by a person.' });
      await resume();
      continue;
    }
    let r: BaselineCheckResult;
    try {
      r = await gateCall(ctx, force);
    } catch (err) {
      if (w.rt.cancelRequested) throw new TaskCancelled();
      if (w.rt.stopRequested) continue;
      await setState(w, 'failed', 'baseline', { error: errorText(err) });
      await resume();
      continue;
    }
    if (w.rt.cancelRequested) throw new TaskCancelled();
    if (w.rt.stopRequested) continue;
    if (r.result !== 'failed') return;
    await failUntilRetry(w, 'baseline', baselineStopText(r));
    await setState(w, 'coding', 'baseline');
    force = true;
  }
}

export async function baselineGate(ctx: GateContext): Promise<void> {
  const { w, pipeline } = ctx;
  await setState(w, 'coding', 'baseline');
  if (ctx.earlyBaseline) return stoppableGate(ctx);
  let force = false;
  for (;;) {
    const r = await guarded(w, 'baseline', () =>
      baselineActivity(pipeline.prepare, pipeline.check)({ taskId: w.taskId, force }),
    );
    if (r.result !== 'failed') return;
    await failUntilRetry(w, 'baseline', baselineStopText(r));
    await setState(w, 'coding', 'baseline');
    force = true;
  }
}
