import type { EpicStory } from '@ai-factory/shared';

const FIX_PREFIX = 'fix-';
const SYNC_PREFIX = 'sync-';

export const fixStoryKey = (prRound: number) => `${FIX_PREFIX}${prRound}`;
const syncStoryKey = (n: number) => `${SYNC_PREFIX}${n}`;

export const isFollowUpStory = (key: string) => key.startsWith(FIX_PREFIX) || key.startsWith(SYNC_PREFIX);

export const mergeDefaultText = (defaultBranch: string) =>
  `Merge origin/${defaultBranch} into the task branch with "git merge origin/${defaultBranch}" and resolve each ` +
  'conflict. Keep the behavior of the merged stories of the epic and the new behavior of the target branch.';

export function fixStory(prRound: number, remarks: string[], merge: string, ciFailures: string | null): EpicStory {
  const failedChecks = ciFailures
    ? `\n\nThe CI checks of the final PR also failed. Change the code so that each failed check below passes.\n\n${ciFailures}`
    : '';
  return {
    key: fixStoryKey(prRound),
    title: `Fix the review of the final PR, round ${prRound}`,
    body:
      'A reviewer selected "Request changes" on the final PR of the epic. Change the code for each remark below. ' +
      'Keep the behavior of the merged stories that the remarks do not touch.\n\n' +
      merge +
      (remarks.join('\n') || '- The review has no text. Read the review on GitHub.') +
      failedChecks,
    acceptance: [
      'Each remark of the review is fixed, or the PR description tells why not.',
      ...(ciFailures ? ['Each failed CI check passes.'] : []),
    ],
    dependsOn: [],
    areas: [],
  };
}

export function ciFixStory(prRound: number, ciFailures: string, merge: string): EpicStory {
  return {
    key: fixStoryKey(prRound),
    title: `Fix the CI checks of the final PR, round ${prRound}`,
    body:
      'The CI checks of the final PR of the epic failed. Change the code so that each failed check below passes. ' +
      'Keep the behavior of the merged stories that the failures do not touch.\n\n' +
      merge +
      ciFailures,
    acceptance: ['Each failed CI check passes.'],
    dependsOn: [],
    areas: [],
  };
}

export function syncStory(n: number, defaultBranch: string, problem = ''): EpicStory {
  return {
    key: syncStoryKey(n),
    title: `Merge ${defaultBranch} into the epic branch`,
    body:
      `The sync of the epic branch with the target branch ${defaultBranch} failed. ${mergeDefaultText(defaultBranch)} ` +
      'Make no other change. The spec is only this merge.' +
      (problem ? `\n\nThe problem:\n${problem}` : ''),
    acceptance: [`The task branch contains origin/${defaultBranch}.`, 'The check of the project passes.'],
    dependsOn: [],
    areas: [],
  };
}

export const emptyRoundNote = (empty: boolean) =>
  empty ? ' The agent made no commit in the last conflict round: read the log of its run.' : '';

export function mergeBaseText(reason: string, keep: string): string {
  return `${reason} Merge the base branch first, as the conflict round rule tells. Keep the behavior of the spec and of ${keep}.`;
}

export function storyPrAction(end: { open: boolean; mergedAt: Date | null }): 'stop' | 'skip' | 'merge' {
  if (end.mergedAt) return 'skip';
  return end.open ? 'merge' : 'stop';
}

export const storiesToRemove = <T extends { storyKey: string }>(stored: T[], planKeys: string[]): T[] =>
  stored.filter((s) => !isFollowUpStory(s.storyKey) && !planKeys.includes(s.storyKey));
