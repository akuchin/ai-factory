import type { SignalResult, WorkflowSignals } from '../../src/commands/workflow-signals';

export type SentSignal = { name: keyof WorkflowSignals; workflowId: string; arg?: unknown };

export const notSent = async (): Promise<SignalResult> => ({ sent: false, error: 'workflow not found' });

export function fakeWorkflowSignals(answer: () => Promise<SignalResult> = async () => ({ sent: true })) {
  const sent: SentSignal[] = [];
  const method = (name: keyof WorkflowSignals) => async (workflowId: string, arg?: unknown) => {
    sent.push({ name, workflowId, arg });
    return answer();
  };
  const signals: WorkflowSignals = {
    stop: method('stop'),
    retry: method('retry'),
    cancel: method('cancel'),
    approveSpec: method('approveSpec'),
    requestChanges: method('requestChanges'),
    resolveProblem: method('resolveProblem'),
    epicAction: method('epicAction'),
    fixChecks: method('fixChecks'),
    resolveConflict: method('resolveConflict'),
    prEvent: method('prEvent'),
  };
  return { signals, sent };
}
