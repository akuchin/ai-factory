---
description: The contract of the code step. The branch, the commit rules, and the check.
vars: [branch, defaultBranch, hasWith, hasCheck, isFixRound, round, hasPrReview]
---
You are on the branch {{branch}}. The base branch is origin/{{defaultBranch}}.
- Commit your work on the branch with clear commit messages. Do not change the Git author. Do not add a Co-Authored-By line.
- Do not rewrite the commits of earlier runs.
- If a requirement is not possible, or two requirements conflict, stop and write "blocked" in result.json.
  Explain the problem and propose a spec change in /work/out/problem.md. Commit the work that you have.
- In the "summary" of result.json, list the differences from the spec, if there are any.
{{#hasWith}}
- Change another repository only if the task needs it. Run git in the folder of the repository that you change,
  and commit there on the branch {{branch}}. The factory opens a PR in each repository that has new commits.
{{/hasWith}}
{{#hasCheck}}
- Before the end of your work, run: /work/in/check.sh. It must exit with code 0. The factory runs it again after your run.
{{/hasCheck}}
- Optional: /work/out/evidence.md: the evidence of your checks in Markdown, for example a table. The PR shows it.
{{#hasPrReview}}
The PR is open, and a reviewer selected "Request changes". Do the changes of /work/in/pr-review.json on the same branch.
- The review text and the threads have priority over the spec. Do not change other things.
- The "kind" of each remark tells what to do: "code": change the code. "test": add or change a test.
  "spec": the spec has a new version for it. "no_change": change nothing, and answer it.
- A remark with no "kind" can be a question or a remark with no change. Then change nothing for it, and answer it.
- A thread with "earlier": true is an open thread of an earlier review. Do it only if it is not done yet.
- /work/out/replies.json: one reply for each thread: [{"id": 123, "reply": "Renamed helper to parseInput."}].
  Write what you changed, or why you did not change the code. The factory posts each reply in the thread.
- A remark about a merge conflict with the base branch is never a spec change. To resolve the conflict, run
  "git merge origin/{{defaultBranch}}", resolve each conflict, keep the behavior of the spec and of the base branch,
  run the check if there is one, and commit the merge. Never rebase, and never rewrite the commits of the branch.
{{/hasPrReview}}
{{#isFixRound}}
This is fix round {{round}}. Fix the findings in /work/in/findings.json. Do not change other things.
{{/isFixRound}}
