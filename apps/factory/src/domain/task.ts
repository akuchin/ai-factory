import type { EpicStory, TaskKind, TaskState, WithPrDto } from '@ai-factory/shared';

export interface IssueRef {
  number: number;
  title: string;
  url: string;
}

export interface TriggeredIssue extends IssueRef {
  author: string;
  trusted: boolean;
}

export interface GitAuthor {
  name: string;
  email: string;
}

export interface Task {
  id: number;
  kind: TaskKind;
  epicId: number | null;
  storyKey: string;
  story: EpicStory | null;
  storySkipped: boolean;
  baseBranch: string | null;
  mergedSha: string | null;
  repo: string;
  issueNumber: number;
  title: string;
  issueUrl: string;
  workflowId: string;
  state: TaskState;
  step: string | null;
  stepState: TaskState | null;
  round: number;
  note: string | null;
  error: string | null;
  labelPresent: boolean;
  costUsd: number;
  runMs: number;
  inputTokens: number;
  outputTokens: number;
  activeRunId: string | null;
  activeRunStartedAt: Date | null;
  activeRunWaitingFor: string | null;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
  branch: string | null;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  withPrs: WithPrDto[];
  statusLabel: string | null;
  labeledAt: Date | null;
  prMergedAt: Date | null;
  prClosedAt: Date | null;
  prRound: number;
  prReviewId: number | null;
  githubWrite: boolean | null;
  gitAuthor: GitAuthor | null;
  prConflictBase: string | null;
}

export interface FollowedPr {
  taskId: number;
  prNumber: number | null;
  state: TaskState;
  workflowId: string;
  prReviewId: number | null;
  prConflictBase: string | null;
  baseBranch: string | null;
}
