import type { WorkflowHandle } from '@temporalio/client';

export async function signalsHandled(handle: WorkflowHandle): Promise<void> {
  await handle.query('__stack_trace');
}

export async function workflowIdle(handle: WorkflowHandle, openActivities = 0): Promise<void> {
  let seen = -1;
  for (;;) {
    await signalsHandled(handle);
    const { historyLength, raw } = await handle.describe();
    if ((raw.pendingActivities?.length ?? 0) <= openActivities && historyLength === seen) return;
    seen = historyLength;
    await new Promise((r) => setTimeout(r, 5));
  }
}
