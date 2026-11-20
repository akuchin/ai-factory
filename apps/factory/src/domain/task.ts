import type { EpicStory, TaskKind, TaskState, WithPrDto } from '@ai-factory/shared';

export interface IssueRef {
  number: number;
  title: string;
  url: string;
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
  /** The story of the plan. null for a task and an epic. */
  story: EpicStory | null;
  storySkipped: boolean;
  /** null: the default branch. */
  baseBranch: string | null;
  /** A story that the factory merged with no PR: its commit on the epic branch. */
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
  /** The last "Request changes" review that the workflow took. */
  prReviewId: number | null;
  /** The value of github.write at the start of the task. null: a task from before the setting was saved. */
  githubWrite: boolean | null;
  gitAuthor: GitAuthor | null;
  /** The base branch that the PR has a conflict with. null: no conflict, or not known. */
  prConflictBase: string | null;
}

export interface FollowedPr {
  taskId: number;
  /** null: a simulated PR. */
  prNumber: number | null;
  state: TaskState;
  workflowId: string;
  prReviewId: number | null;
  prConflictBase: string | null;
  baseBranch: string | null;
}
