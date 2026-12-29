import { type Client, WorkflowNotFoundError } from '@temporalio/client';
import type { SignalDefinition } from '@temporalio/workflow';
import type { SignalResult, WorkflowSignals } from '../commands/workflow-signals';
import { errorMessage } from '../util';
import {
  approveSpecSignal,
  cancelSignal,
  epicActionSignal,
  fixChecksSignal,
  prEventSignal,
  requestChangesSignal,
  resolveConflictSignal,
  resolveProblemSignal,
  retrySignal,
  stopSignal,
} from './signals';

export function createWorkflowSignals(client: Client): WorkflowSignals {
  const send = async <Args extends unknown[]>(
    workflowId: string,
    signal: SignalDefinition<Args>,
    ...args: Args
  ): Promise<SignalResult> => {
    try {
      await client.workflow.getHandle(workflowId).signal(signal, ...args);
      return { sent: true };
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return { sent: false, error: errorMessage(err) };
      throw err;
    }
  };
  return {
    stop: (id) => send(id, stopSignal),
    retry: (id) => send(id, retrySignal),
    cancel: (id) => send(id, cancelSignal),
    approveSpec: (id, approval) => send(id, approveSpecSignal, approval),
    requestChanges: (id) => send(id, requestChangesSignal),
    resolveProblem: (id, decision) => send(id, resolveProblemSignal, decision),
    epicAction: (id, action) => send(id, epicActionSignal, action),
    fixChecks: (id) => send(id, fixChecksSignal),
    resolveConflict: (id, request) => send(id, resolveConflictSignal, request),
    prEvent: (id, event) => send(id, prEventSignal, event),
  };
}
