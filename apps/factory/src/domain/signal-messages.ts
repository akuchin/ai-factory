import type { ApprovalUser, EpicAction, SpecProblemAction } from '@ai-factory/shared';

export interface SpecApprovalMessage {
  version: number;
  user?: ApprovalUser;
  repos?: string[];
}

export interface ProblemDecision {
  action: Exclude<SpecProblemAction, 'cancel'>;
  instruction: string | null;
}

export type EpicActionMessage =
  | { action: Extract<EpicAction, 'skip' | 'restart'>; key: string }
  | { action: Extract<EpicAction, 'retry_sync' | 'resolve_sync'> }
  | { action: Extract<EpicAction, 'replan'>; instruction: string };

type MissingActions = Exclude<EpicAction, EpicActionMessage['action']>;
export const ALL_EPIC_ACTIONS_HAVE_A_MESSAGE: [MissingActions] extends [never] ? true : never = true;
