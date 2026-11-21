import type { Task } from './task';

/** The factory deletes only the branches with this prefix. */
export const BRANCH_PREFIX = 'factory/';

export const branchFor = (issueNumber: number) => `${BRANCH_PREFIX}${issueNumber}`;

/** Not factory/epic-<issue>/<key>: Git cannot keep a branch and a folder with the same name. */
export const branchOf = (task: Pick<Task, 'issueNumber' | 'storyKey'>) =>
  task.storyKey ? `${BRANCH_PREFIX}${task.issueNumber}-${task.storyKey}` : branchFor(task.issueNumber);

export const epicBranchFor = (issueNumber: number) => `${BRANCH_PREFIX}epic-${issueNumber}`;

export const isFactoryBranch = (branch: string) => branch.startsWith(BRANCH_PREFIX);
