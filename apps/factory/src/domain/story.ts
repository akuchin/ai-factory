import type { EpicStory } from '@ai-factory/shared';

const FIX_PREFIX = 'fix-';
const SYNC_PREFIX = 'sync-';

export const fixStoryKey = (prRound: number) => `${FIX_PREFIX}${prRound}`;
export const syncStoryKey = (n: number) => `${SYNC_PREFIX}${n}`;

/** A story that the factory makes after the plan: it is not in the plan, so a new plan version keeps it. */
export const isFollowUpStory = (key: string) => key.startsWith(FIX_PREFIX) || key.startsWith(SYNC_PREFIX);

export const mergeDefaultText = (defaultBranch: string) =>
  `Merge origin/${defaultBranch} into the task branch with "git merge origin/${defaultBranch}" and resolve each ` +
  'conflict. Keep the behavior of the merged stories of the epic and the new behavior of the default branch.';

/** A "Request changes" review of the final PR: one story that fixes all remarks on the epic branch. */
export function fixStory(prRound: number, remarks: string[], merge: string): EpicStory {
  return {
    key: fixStoryKey(prRound),
    title: `Fix the review of the final PR, round ${prRound}`,
    body:
      'A reviewer selected "Request changes" on the final PR of the epic. Change the code for each remark below. ' +
      'Keep the behavior of the merged stories that the remarks do not touch.\n\n' +
      merge +
      (remarks.join('\n') || '- The review has no text. Read the review on GitHub.'),
    acceptance: ['Each remark of the review is fixed, or the PR description tells why not.'],
    dependsOn: [],
    areas: [],
  };
}

/** A sync conflict that a person gives to an agent: one story that merges the default branch into the epic branch. */
export function syncStory(n: number, defaultBranch: string): EpicStory {
  return {
    key: syncStoryKey(n),
    title: `Merge ${defaultBranch} into the epic branch`,
    body:
      `The default branch ${defaultBranch} has a merge conflict with the epic branch. ${mergeDefaultText(defaultBranch)} ` +
      'Make no other change. The spec is only this merge.',
    acceptance: [`The task branch contains origin/${defaultBranch}.`, 'The check of the project passes.'],
    dependsOn: [],
    areas: [],
  };
}

export const emptyRoundNote = (empty: boolean) =>
  empty ? ' The agent made no commit in the last conflict round: read the log of its run.' : '';

/** The merge command with the name of the base branch is in the code contract (the flag mergeBase). */
export function mergeBaseText(reason: string, keep: string): string {
  return `${reason} Merge the base branch first, as the conflict round rule tells. Keep the behavior of the spec and of ${keep}.`;
}
