---
description: The contract of the code step. The branch, the commit rules, and the check.
vars: [branch, defaultBranch, hasWith, hasCheck, isFixRound, round]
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
- Before the end of your work, run: sh /work/in/check.sh. It must exit with code 0. The factory runs it again after your run.
{{/hasCheck}}
- Optional: /work/out/evidence.md: the evidence of your checks in Markdown, for example a table. The PR shows it.
{{#isFixRound}}
This is fix round {{round}}. Fix the findings in /work/in/findings.json. Do not change other things.
{{/isFixRound}}
