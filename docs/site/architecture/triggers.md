# Triggers

<ArchDiagram name="triggers" alt="GitHub issue, Jira issue, and PR review go to the poller. The dashboard goes to the HTTP API. Both send to the task workflow." />

| Trigger | Effect |
|---|---|
| A GitHub issue gets the label `factory` | A new task. The poller reads the issues each 30 seconds. |
| A Jira issue goes to the trigger status (default `AI-FACTORY`) | A new task. |
| A "Request changes" review on the PR | A PR round. Only `OWNER`, `MEMBER`, and `COLLABORATOR` reviews count. |
| A conflict of the PR with its base branch | A conflict round, with `prConflict: auto`. With `button`, a person starts it. |
| A dashboard button | Approve, retry, cancel, or resolve conflicts. The API sends a signal to the workflow. |

Only a person with write access to the repository can add a label. So only such a person can start a task.
