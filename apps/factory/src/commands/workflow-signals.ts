import type { PrEvent } from '../domain/pr';
import type { EpicActionMessage, ProblemDecision, SpecApprovalMessage } from '../domain/signal-messages';

export type SignalResult = { sent: true } | { sent: false; error: string };

export interface WorkflowSignals {
  stop(workflowId: string): Promise<SignalResult>;
  retry(workflowId: string): Promise<SignalResult>;
  cancel(workflowId: string): Promise<SignalResult>;
  approveSpec(workflowId: string, approval: SpecApprovalMessage): Promise<SignalResult>;
  requestChanges(workflowId: string): Promise<SignalResult>;
  resolveProblem(workflowId: string, decision: ProblemDecision): Promise<SignalResult>;
  epicAction(workflowId: string, action: EpicActionMessage): Promise<SignalResult>;
  fixChecks(workflowId: string): Promise<SignalResult>;
  resolveConflict(workflowId: string, request: { source: 'person' | 'poller' }): Promise<SignalResult>;
  prEvent(workflowId: string, event: PrEvent): Promise<SignalResult>;
}
