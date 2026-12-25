import { guarded, setState, syncActivity, TaskCancelled } from './runtime';
import type { StepContext } from './task-steps';

export async function syncBranch({ w, pipeline }: StepContext, checkedTips: Readonly<Record<string, string>>) {
  const { rt, taskId } = w;
  await setState(w, 'coding', 'sync');
  const synced = await guarded(w, 'sync', () =>
    syncActivity(
      w,
      pipeline.prepare,
      pipeline.check,
    )({
      taskId,
      step: pipeline.code,
      check: pipeline.check,
      round: rt.round,
      prRound: rt.prRound,
      checkedTips,
    }),
  );
  if (rt.cancelRequested) throw new TaskCancelled();
  await setState(w, 'coding', 'sync', { note: synced.note });
  return synced;
}
