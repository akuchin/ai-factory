import { defineSignal } from '@temporalio/workflow';
import type { ApprovalUser, EpicAction, SpecProblemAction } from '@ai-factory/shared';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const cancelSignal = defineSignal('cancel');
export const approveSpecSignal =
  defineSignal<[{ version: number; user?: ApprovalUser; repos?: string[] }]>('approveSpec');
export const requestChangesSignal = defineSignal('requestChanges');
export const resolveProblemSignal =
  defineSignal<[{ action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null }]>('resolveProblem');

export type EpicActionMessage =
  | { action: Extract<EpicAction, 'skip' | 'restart'>; key: string }
  | { action: Extract<EpicAction, 'retry_sync' | 'resolve_sync'> }
  | { action: Extract<EpicAction, 'replan'>; instruction: string };

type MissingActions = Exclude<EpicAction, EpicActionMessage['action']>;
export const ALL_EPIC_ACTIONS_HAVE_A_MESSAGE: [MissingActions] extends [never] ? true : never = true;

export const epicActionSignal = defineSignal<[EpicActionMessage]>('epicAction');

export type PrEvent =
  | { kind: 'merged' }
  | { kind: 'closed' }
  | { kind: 'reopened' }
  | { kind: 'review'; reviewIds: number[] }
  | { kind: 'checks'; headSha: string; result: 'passed' | 'failed' | 'pending' | 'none'; names: string[] };
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');
export const fixChecksSignal = defineSignal('fixChecks');
export const resolveConflictSignal = defineSignal<[{ source: 'person' | 'poller' }]>('resolveConflict');
