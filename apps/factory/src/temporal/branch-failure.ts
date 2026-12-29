import { ApplicationFailure } from '@temporalio/common';
import { BranchRestoreError } from '../git/branch-records';

export const BRANCH_RESTORE_FAILURE = 'BranchRestoreFailure';

export function branchFailure(thrown: unknown): unknown {
  return thrown instanceof BranchRestoreError
    ? ApplicationFailure.nonRetryable(thrown.message, BRANCH_RESTORE_FAILURE)
    : thrown;
}

type Activity = (input: never) => Promise<unknown>;

export function withBranchFailures<T extends Record<string, Activity>>(activities: T): T {
  return Object.fromEntries(
    Object.entries(activities).map(([name, run]) => [
      name,
      async (input: never) => {
        try {
          return await run(input);
        } catch (err) {
          throw branchFailure(err);
        }
      },
    ]),
  ) as T;
}
