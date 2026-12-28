import type { Task } from './task';

export const BOOTSTRAP_BRANCH = 'ai-factory/bootstrap';

type BranchKey = Pick<Task, 'issueKey' | 'branchPrefix'>;

export const branchFor = (t: BranchKey) => `${t.branchPrefix}/${t.issueKey}`;

export const branchOf = (task: BranchKey & Pick<Task, 'storyKey'>) =>
  task.storyKey ? `${task.branchPrefix}/${task.issueKey}-${task.storyKey}` : branchFor(task);

export const epicBranchFor = (t: BranchKey) => `${t.branchPrefix}/epic-${t.issueKey}`;

export const ASSETS_SUFFIX = '/assets';

export const assetsBranchFor = (branchPrefix: string) => `${branchPrefix}${ASSETS_SUFFIX}`;

export const isTaskBranch = (branch: string, branchPrefix: string) => branch.startsWith(`${branchPrefix}/`);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const branchPatternMatches = (patterns: string[], name: string): boolean =>
  patterns.some((p) => new RegExp(`^${p.split('*').map(escapeRegExp).join('.*')}$`, 's').test(name));

export const branchValuesFromLabels = (labels: string[], prefix: string): string[] =>
  labels.filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length).trim());
