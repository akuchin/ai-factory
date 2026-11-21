import type { Task } from './task';

export const BRANCH_PREFIX = 'factory/';

export const branchFor = (issueNumber: number) => `${BRANCH_PREFIX}${issueNumber}`;

export const branchOf = (task: Pick<Task, 'issueNumber' | 'storyKey'>) =>
  task.storyKey ? `${BRANCH_PREFIX}${task.issueNumber}-${task.storyKey}` : branchFor(task.issueNumber);

export const epicBranchFor = (issueNumber: number) => `${BRANCH_PREFIX}epic-${issueNumber}`;

export const isFactoryBranch = (branch: string) => branch.startsWith(BRANCH_PREFIX);
