import { defineSignal } from '@temporalio/workflow';
import type { ApprovalUser, EpicAction, SpecProblemAction } from '@ai-factory/shared';

export const stopSignal = defineSignal('stop');
export const retrySignal = defineSignal('retry');
export const cancelSignal = defineSignal('cancel');
/** The version is the one that the person saw. The factory refuses an old version. */
export const approveSpecSignal = defineSignal<[{ version: number; user?: ApprovalUser }]>('approveSpec');
export const requestChangesSignal = defineSignal('requestChanges');
export const resolveProblemSignal =
  defineSignal<[{ action: Exclude<SpecProblemAction, 'cancel'>; instruction: string | null }]>('resolveProblem');

/**
 * The decisions of a person about an epic. "skip": the dependent stories can start. "restart": a new workflow of a
 * story that ended with no merge. "retry_sync": a person fixed the conflict of the sync. "resolve_sync": a sync story
 * merges the default branch. "replan": a new plan version for the stories that did not start.
 */
export type EpicActionMessage =
  | { action: Extract<EpicAction, 'skip' | 'restart'>; key: string }
  | { action: Extract<EpicAction, 'retry_sync' | 'resolve_sync'> }
  | { action: Extract<EpicAction, 'replan'>; instruction: string };

// Type check: a new action in EPIC_ACTIONS with no variant of the message is an error here.
type MissingActions = Exclude<EpicAction, EpicActionMessage['action']>;
export const ALL_EPIC_ACTIONS_HAVE_A_MESSAGE: [MissingActions] extends [never] ? true : never = true;

export const epicActionSignal = defineSignal<[EpicActionMessage]>('epicAction');

/** The poller sends what it sees on GitHub. The workflow takes only the events that it waits for. */
export type PrEvent =
  | { kind: 'merged' }
  | { kind: 'closed' }
  | { kind: 'reopened' }
  | { kind: 'review'; reviewIds: number[] };
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');
/** The poller sends it for each new conflict mark. The workflow decides with `prConflict` of the task pipeline. */
export const resolveConflictSignal = defineSignal<[{ source: 'person' | 'poller' }]>('resolveConflict');
