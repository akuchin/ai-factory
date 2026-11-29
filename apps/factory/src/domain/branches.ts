import type { Task } from './task';

export const BOOTSTRAP_BRANCH = 'ai-factory/bootstrap';
export const BRANCH_PREFIX = 'factory/';

export const branchFor = (issueKey: string) => `${BRANCH_PREFIX}${issueKey}`;

export const branchOf = (task: Pick<Task, 'issueKey' | 'storyKey'>) =>
  task.storyKey ? `${BRANCH_PREFIX}${task.issueKey}-${task.storyKey}` : branchFor(task.issueKey);

export const epicBranchFor = (issueKey: string) => `${BRANCH_PREFIX}epic-${issueKey}`;

export const isFactoryBranch = (branch: string) => branch.startsWith(BRANCH_PREFIX);
