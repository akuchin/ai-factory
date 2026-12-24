# Triggers

<ArchDiagram name="triggers" alt="GitHub issue, Jira issue, and PR events go to the poller. The dashboard goes to the HTTP API. Both send to the task workflow." />

| Trigger | Effect |
|---|---|
| A GitHub issue gets the label `factory` | A new task. The poller reads the issues each 30 seconds. The poller refuses the issue if its author is not trusted, or if its title does not match `commitMessage.pattern` (when the repository sets it). |
| A Jira issue goes to the trigger status (default `AI-FACTORY`) | A new task. The poller refuses the issue if its title does not match `commitMessage.pattern` (when the repository sets it). |
| A person moves a Jira issue out of the trigger status | The poller cancels the task, if the task has no PR yet. A move by the factory itself cancels nothing. |
| A "Request changes" review on the PR | A PR round. Only reviews of `OWNER`, `MEMBER`, and `COLLABORATOR` count, unless the repository sets `authors: any`. |
| The PR is merged, closed, or opened again | The poller sends the event to the workflow. Merged: the task is `merged`. Closed with no merge: the task goes to `pr_closed` and waits there `prClosedDays` (default 14) for a reopen. Opened again: the task goes to `pr_checks`, or to `pr_ready` when there are no CI checks to wait for. |
| The CI checks of the PR end | With `prChecks` not `off`, the poller sends the result to the workflow. Passed: the task goes to `pr_ready`. Failed: a CI round with `auto` (the default), or `pr_ready` with the button **Fix checks**. |
| A conflict of the PR with its base branch | A conflict round. With `prConflict: button` (the default), a person clicks **Resolve conflicts**. With `auto`, the factory starts it. |
| A dashboard button | For example approve, stop, retry, cancel, fix checks, or resolve conflicts. The API sends a signal to the workflow. |

## Who can start a task

- GitHub: only a person with write access to the repository can add a label. The poller also checks the author of the issue: with `authors: trusted` (the default), the author must be `OWNER`, `MEMBER`, `COLLABORATOR`, or a Bot. With `authors: any`, all authors are trusted.
- Jira: the permissions of the Jira project decide who can move an issue to the trigger status. The factory does not check the author of a Jira issue.
