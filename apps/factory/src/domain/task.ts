import type { IssueRef } from './issue';
import { type CommitMessage, withPrefix } from './commit-message';
import type { EpicStory, TaskKind, TaskState, TrackerKind, WithPrDto } from '@ai-factory/shared';

export const githubIssueRef = (number: number, title: string, url: string): IssueRef => ({
  tracker: 'github',
  key: String(number),
  number,
  title,
  url,
});

export function githubIssueNumber(task: {
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
}): number {
  if (task.tracker === 'jira' || task.issueNumber === null) {
    throw new Error(`The issue ${task.issueKey} is not a GitHub issue`);
  }
  return task.issueNumber;
}

export const workflowIdFor = (ref: { repo: string; tracker: TrackerKind; key: string }) =>
  ref.tracker === 'jira' ? `task:jira:${ref.key}` : `task:${ref.repo}#${ref.key}`;

export const prTitle = (task: Pick<Task, 'tracker' | 'issueKey' | 'title'> & Partial<Pick<Task, 'commitMessage'>>) =>
  withPrefix(task.tracker === 'jira' ? `${task.issueKey} ${task.title}` : task.title, task.commitMessage);

export const commitPrefix = (task: Pick<Task, 'tracker' | 'issueKey' | 'commitMessage'>): string | null =>
  task.commitMessage?.prefix ?? (task.tracker === 'jira' ? task.issueKey : null);

export interface TriggeredIssue extends IssueRef {
  author: string;
  trusted: boolean;
  branchValues: string[];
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
  targetBranch: string | null;
  mergedSha: string | null;
  repo: string;
  tracker: TrackerKind;
  issueKey: string;
  issueNumber: number | null;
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
  totalCostUsd: number;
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
  prRepo: string | null;
  withPrs: WithPrDto[];
  statusLabel: string | null;
  labeledAt: Date | null;
  prMergedAt: Date | null;
  prClosedAt: Date | null;
  prRound: number;
  prReviewId: number | null;
  githubWrite: boolean | null;
  gitAuthor: GitAuthor | null;
  commitMessage: CommitMessage | null;
  branchPrefix: string;
  prConflictBase: string | null;
  prChecksFailed: string[] | null;
}

export interface FollowedPr {
  taskId: number;
  prNumber: number | null;
  prRepo: string | null;
  state: TaskState;
  workflowId: string;
  prReviewId: number | null;
  prRound: number;
  prConflictBase: string | null;
  baseBranch: string | null;
  otherPrs: { repo: string; number: number }[];
}

export const leadIsMain = (task: Pick<Task, 'repo' | 'prRepo'>): boolean =>
  task.prRepo === null || task.prRepo === task.repo;
