import type { Task } from './task';

export const branchFor = (issueNumber: number) => `factory/${issueNumber}`;

/** Not factory/epic-<issue>/<key>: Git cannot keep a branch and a folder with the same name. */
export const branchOf = (task: Pick<Task, 'issueNumber' | 'storyKey'>) =>
  task.storyKey ? `factory/${task.issueNumber}-${task.storyKey}` : branchFor(task.issueNumber);

export const epicBranchFor = (issueNumber: number) => `factory/epic-${issueNumber}`;
