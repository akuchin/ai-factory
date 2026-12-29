import { defineSignal } from '@temporalio/workflow';
import type { PrEvent } from '../domain/pr';
import type { EpicActionMessage, ProblemDecision, SpecApprovalMessage } from '../domain/signal-messages';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const cancelSignal = defineSignal('cancel');
export const approveSpecSignal = defineSignal<[SpecApprovalMessage]>('approveSpec');
export const requestChangesSignal = defineSignal('requestChanges');
export const resolveProblemSignal = defineSignal<[ProblemDecision]>('resolveProblem');
export const epicActionSignal = defineSignal<[EpicActionMessage]>('epicAction');
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');
export const fixChecksSignal = defineSignal('fixChecks');
export const resolveConflictSignal = defineSignal<[{ source: 'person' | 'poller' }]>('resolveConflict');
