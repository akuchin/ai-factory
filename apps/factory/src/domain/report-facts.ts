import type { SpecApprovalKind, TaskState, TrackerKind } from '@ai-factory/shared';

export interface FactTask {
  id: number;
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
  title: string;
  state: TaskState;
  createdAt: Date;
  labeledAt: Date | null;
  prNumber: number | null;
  prUrl: string | null;
  prMergedAt: Date | null;
  prClosedAt: Date | null;
  prRound: number;
  specApprovedBy: SpecApprovalKind | null;
  costUsd: number;
}

export interface StateLogRow {
  taskId: number;
  state: TaskState;
  step: string | null;
  at: Date;
}
