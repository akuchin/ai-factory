# PR round

<ArchDiagram name="pr-round" alt="Request changes, triage, then a new spec, code, or only replies. After review and QA, the factory pushes to the same PR." />

| Kind of remark | Route |
|---|---|
| `code` or `test` | The code step changes the code. Then review and QA. |
| `spec` | A new spec version first. The rules of `specApproval` apply. |
| `no_change` | Only a reply in the thread. No push. |

- The reviewer can set the route with a line in the review: `factory: spec` or `factory: code`.
- After the push, the factory replies in each thread and requests a review again.
- `maxPrRounds` limits the PR rounds.
