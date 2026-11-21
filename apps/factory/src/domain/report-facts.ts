import type { SpecApprovalKind, TaskState } from '@ai-factory/shared';

export interface FactTask {
  id: number;
  repo: string;
  issueNumber: number;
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
  /** With the runs of the stories of an epic. */
  costUsd: number;
}

export interface StateLogRow {
  taskId: number;
  state: TaskState;
  step: string | null;
  at: Date;
}
