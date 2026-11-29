---
description: The more repositories of the task. The prompt has this part only if the task has them.
vars: [branch, with]
---
More repositories of this task. Each one is a separate Git checkout on the branch {{branch}}.
They are not files of the main repository in /work/repo.
{{#with}}
- /work/repo/{{path}}: {{repo}}. The base branch is origin/{{defaultBranch}}.{{#description}} {{description}}{{/description}}
{{/with}}
