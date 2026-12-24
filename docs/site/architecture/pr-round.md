# PR round

<ArchDiagram name="pr-round" alt="Request changes, a sync with the base branch if the PR has the conflict mark, triage, then a new spec, code, or only replies. After review and QA, the factory pushes to the same PR. A failed CI check after the push starts a CI round in the code step. For the final PR of an epic, the factory syncs the epic branch and makes a fix story that merges into the epic branch." />

| Kind of remark | Route |
|---|---|
| `code` or `test` | The code step changes the code. Then review and QA. |
| `spec` | A new spec version first. The rules of `specApproval` apply. |
| `no_change` | Only a reply in the thread. No push, except after a merge of the base branch or with a failed CI check (see below). |

- The reviewer can set the route with a line in the review: `factory: spec` or `factory: code`.
- After the push, the factory replies in each thread and requests a review again.
- `maxPrRounds` limits the PR rounds.

## Sync before the triage

If the PR has the conflict mark, the factory first syncs the task branch with the base branch, and then runs the triage. If this sync merged the base branch and the triage gives `no_change`:

- The check passed: the factory pushes the merge and replies in the threads.
- The check failed: the factory starts a fix round for the check findings.

## CI checks

With `prChecks` not `off`, the task waits for the CI checks after each push.

- A failed check starts a CI round: the code step gets the CI errors, with no triage. With `auto` (the default), the factory starts it, up to `maxCiRounds`. With `button`, a person clicks **Fix checks**.
- CI rounds do not count against `maxPrRounds`.
- If the PR has a failed CI check at a "Request changes" review, the agent also gets the CI errors, and the route `no_change` becomes `code`.

## Final PR of an epic

The final PR of an epic has no triage. After "Request changes", the factory syncs the epic branch with the default branch. Then it makes a fix story `fix-<round>` with the remarks of the review. A failed CI check of the final PR also gives a fix story. The fix story runs as the other stories and merges into the epic branch.
