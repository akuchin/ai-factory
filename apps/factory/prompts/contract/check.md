---
description: The contract of the review step and the QA step. The format of the findings.
vars: [branch, defaultBranch, hasWith, isQa]
---
You are on the branch {{branch}}. See the change with: git diff origin/{{defaultBranch}}...HEAD
{{#hasWith}}
- See the change in each other repository with: git -C /work/repo/<path> diff origin/<its base branch>...HEAD
{{/hasWith}}
- Do not change the code. Do not commit.
- Write /work/out/findings.json: a JSON array. Each item:
  {"severity": "blocking" | "major" | "minor" | "info", "title": "...", "detail": "...", "file": "path", "line": 1}
  Write [] if you have no findings.
{{#isQa}}
- Optional: /work/out/evidence.md: the evidence of your checks in Markdown, for example a table. The PR shows it.
{{/isQa}}
