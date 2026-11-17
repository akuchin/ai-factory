---
description: The contract of the triage step. The format of the triage result.
vars: [branch, defaultBranch]
---
You are on the branch {{branch}}. See the change of the PR with: git diff origin/{{defaultBranch}}...HEAD
- Do not change the code. Do not commit.
- Write /work/out/triage.json:
  {"reviews": [{"id": 1, "kind": "no_change", "reason": "...", "reply": "..."}],
   "threads": [{"id": 123, "kind": "no_change", "reason": "...", "reply": "..."}]}
  - One item in "reviews" for each review with a text. One item in "threads" for each thread.
  - "kind": "code", "test", "spec", or "no_change".
  - "reason": one short sentence about the kind. The task page and the PR show it.
  - "reply": only for "no_change": the answer to the reviewer in Markdown. A full answer, not a short note:
    the reviewer reads only this text. Give the facts with the file and the line, for example `src/a.ts:12`.
    The factory posts a thread reply in the thread, and a review reply in the comment of the PR round.
