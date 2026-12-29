# Use the factory

This document tells how to use the dashboard: the pages, the spec review, the epics, the reports, the API tokens, and the settings page. [Use](../README.md#use) in README.md gives the basic steps. The settings are in [CONFIGURATION.md](CONFIGURATION.md).

## Dashboard pages

The top bar has the pages **Board**, **Runners**, **Repositories**, and **Reports**. The user menu has **Profile**, **Settings** (only for an admin), **API tokens** (only with a login), **Temporal** (opens the Temporal UI at `temporal.uiUrl`), **Theme**, and **Sign out**. With no login, the menu has only **Profile**, **Settings**, **Temporal**, and **Theme**. Before the user menu, a **Docs** link opens the documentation (`docsUrl`) in a new tab. The login page has no such link.

- **Board**: "Needs you" at the top shows a card for each task that waits for a person (`spec_review`, `needs_spec_change`, `epic_blocked`, `failed`, `stopped`), with its reason and the next action. A table below shows all other tasks, with filter tabs ("All", "In progress", "Done", "Cancelled"), a search, a repository menu, and pages. The search and the repository menu filter only the table. The URL keeps the tab, the repository, the search, and the page. When no task matches the filters, the table shows "No tasks match the filters.". **Clear filters** resets the tab, the search, the repository, and the page.
- **Live log**: the log of a run on the task page can be approximately 1 second late.
- **Task page**: the sidebar shows the status, the actions that the state permits, and the runs by round, the newest first. The main column shows the problems, the PR reviews, the spec or the plan, and the pipeline. A click on a run opens it in the main column with its summary and evidence. **Open log** shows the log over the full window. The log marks the lines of a subagent with `[subagent]`, and the token line shows the cache write when the agent gives it. The URL keeps the open run (`?run=<run ID>`). An old link with `?log=<run ID>` opens the same run. In a round, the newest finished run of each step is a full row. The older `failed` and `interrupted` runs of that step collapse into one line below the next newer row of the step, for example "9 failed attempts", with their total cost and the last error. A click opens or closes the line. A link to a run in the line opens it. Live, successful, and cancelled runs, and runs that asked for repositories, do not collapse.
- **Runners**: a card for each runner of `factory.yaml`: the state (`online` or not), the power state of a runner on demand with its last start and stop, the free disk space of a Docker runner (**low disk space**: the runner gets no new runs, see [Disk space of the runners](CONFIGURATION.md#disk-space-of-the-runners)), the labels, the type, the host, the time of the last contact, the busy slots of all slots, and the active runs with a link to each task. One run uses one slot.
- **Repositories**: each repository with its checks: the token or the App key is valid, the token has access or the App is installed, the trigger label exists (for Jira: the Jira check), and `.ai-factory/pipeline.yaml` is correct. A repository with `with` repositories gets one more check. **Check again** runs the checks again. An admin can edit the repositories here: **Add repository**, **Edit**, **Duplicate**, **Remove**, **Export**, and **Import**. **Create label** makes the missing trigger label, and **Bootstrap `.ai-factory/`** opens a PR with a `.ai-factory/` folder: from a template, or from an [onboarding run](#onboarding-run). See [Add a repository from the dashboard](CONFIGURATION.md#add-a-repository-from-the-dashboard).

  An admin can also click **Check environment**. The factory then starts the container of the repository (the same image, runner, and preparation as for a task), checks out the default branch, runs the prepare script and then the check script, and starts no agent. The check "The environment works" shows the result and the time. Below the checks, the page shows the report of the last run: one line for each step (`runner`, `workspace`, `repository`, `prepare`, `check`) with its status, exit code, and time, the last 50 lines of a failed step, the findings of `out/check.json`, and the lines with "command not found". For a template with [`dockerfile`](CONFIGURATION.md#an-image-from-a-dockerfile), the check also builds the image if the runner host does not have it. A failed build shows in the step `workspace`. While a run is running, the button is off. The periodic checks do not start a run. The report keeps only these log tails, not a full run log. A run on the default branch gives the prepare script the project secrets of the `code` step. When the bootstrap PR is open, the admin can select the bootstrap branch: this run gets no project secrets.
- **Theme**: Catppuccin, Nord, or GitHub (the default), each with a light and a dark variant. The button in the top bar changes the color mode. Before the first click, the color mode follows the system.

## Onboarding run

An agent makes `.ai-factory/` for a repository in the container that its tasks use. An admin opens the "Repositories" page, selects **With an agent** next to **Bootstrap `.ai-factory/`**, and clicks the button. The repository must be saved. The factory needs `github.write: true`. The run does not start when the default branch has `.ai-factory/pipeline.yaml`, when a bootstrap PR is open, or when an environment check or another onboarding run of the repository is running.

A round is one agent run and one environment check of its files, with no project secrets. When the check fails, the agent gets the report and changes the files. The number of rounds is `onboarding.maxRounds`. During the run, the page shows the round and the phase, and you cannot start an environment check or the template mode. There is no stop button: the time, cost, and round limits stop the run.

After the run, the page shows the state, the rounds, the open problems, the decisions, and the PR:

| State | Meaning |
|---|---|
| `passed` | The preparation and the check passed. The factory opened a PR. |
| `unresolved` | No round passed. The factory opened a **draft** PR with the last files. |
| `error` | There is no PR. The page shows the reason. Correct it and start the run again. |

The report goes away when the default branch has a correct `.ai-factory/pipeline.yaml`, usually after the merge of the PR.

The PR body has the result, each round, the open problems, the decisions, and the commands that the agent ran. The factory never merges the PR, and a "Request changes" review does not start the agent.

- **Normal PR**: read each line of `check.sh` and `prepare.sh`: after the merge they run on the runners, and `prepare` can get the project secrets. Check the decisions, then merge. After the merge, click **Check environment** on the default branch.
- **Draft PR**: do the open problems first, for example add a tool or a secret in `factory.yaml`. Then correct the files on the branch, or close the PR and start the run again.

## Attachments of an issue

The agent gets the attachments of the issue (images, PDF files, archives, logs, videos, and all other files) as files in `/work/in/attachments/`, and the issue text that it gets points to these files. The factory only copies the files: the agent opens, unpacks, or converts them in its container.

- The attachments are those in the issue text and in the comments that the agent gets. A story gets the attachments of its text and of the epic text.
- GitHub: the files, images, and videos that you attach to an issue or a comment, and images on `*.githubusercontent.com`. A link to another host or another repository stays a link.
- Jira: the attachments that the description and the comments show. The other attachments of the issue are in a list `## Attachments` at the end of the issue text. A story gets no such list.
- Links in code blocks do not change. Attachments in PR review comments and spec comments, and attachments in the dashboard, are not included.

**A private GitHub repository:** the factory can get images and videos, but it can probably not get other files (for example, a PDF or a zip). GitHub has no documented way to download them with a token, so the file gets the mark "not public". Put the file in the repository, or paste its text into the issue. This limit is **not tested with a real private repository**.

**Videos:** the images of the factory have no `ffmpeg`, so the agent cannot look at a video. It tells this in its report. A project that needs videos adds it with [a `dockerfile`](CONFIGURATION.md#an-image-with-a-video-tool).

An attachment that is not available does not stop the task. The agent reads `[Attachment not available: <name>: <reason>]` in place of the attachment, and the run log has a warning with its position. The reasons are: not found, not public, download failed, time limit, host not permitted after a redirect, file too large, total size limit, too many attachments. The input line of the run log shows the number, for example `issue text, 3 attachments (1 not available)`. See `issueAttachments` in [Other settings](CONFIGURATION.md#other-settings-in-factoryyaml) for the limits.

The agent opens a file with its own tools. The base image has `unzip`, `xz`, and the PDF tools of `poppler-utils`. These results for images come from the documents and the reports of the agents. The attachments are **not tested with the factory**:

| Agent | Image files |
|---|---|
| Claude Code | Its file read tool opens images. |
| Copilot CLI | Its `view` tool opens PNG images (reported for version 1.0.105). |
| OpenCode | Its `read` tool has open bug reports: it can refuse an image file, also with a model that reads images. |

If an agent or its model cannot read a file, the task continues with the text only.

## Screenshots

For a change of a user interface, the agents open the mockups of the issue and compare the result with them. The comparison is not pixel-exact: a missing element, a wrong order, a missing state, or a broken layout is a defect. A small difference in spacing or font is not.

If a browser is available in the run (for example, with the image `ai-factory-web`), the code and QA steps add screenshots to their evidence.

- **PR**: the section "Evidence" shows the images. The final PR of an epic has one part for each merged story with evidence. If the text is too long for GitHub, a story part has only its screenshots and a link to the task page.
- **Task page**: the evidence of a run shows the images. After `screenshots.keepDays`, the page shows a mark in their place. The images in the PR stay.
- A mark `[Screenshot not available: <name>: <reason>]` tells that an image is not available. After `upload failed` or `time limit`, the next write of the PR text tries again. `upload failed` can come from GitHub or from the [object store](CONFIGURATION.md#object-store).

An image on GitHub cannot be removed by the factory. Use only test data on the screens.

## Review a spec

- The spec has a tab for each version and two views: **Document** (the rendered spec with its diagrams) and **Changes** (the line changes from the previous version). Outside the review, the task page shows only the first lines of the spec and a button that shows the full spec.
- Use 💬 next to a block to comment on it, or write a general comment on the whole spec. A block of a new version that changed has the mark "changed".
- After a revision, each comment has the reply of the agent. Resolve the comment, or add a new comment to the block in the new version.
- The spec header has a switch `EN | <codes>` for the review languages of the repository. In a language mode, the page shows the translated text blocks, agent replies, and questions. `code` and `mermaid` blocks, and the **Changes** view, stay in English. A block with no translation shows English with the mark `EN`. If the translation fails, the page shows English and an error line. The review actions stay available.
- A comment in a language mode is translated to English before you save it. Correct the English text, then save. If the translation fails, select **Save untranslated**: the comment gets the mark "not translated", and the factory tries again at the next **Request changes**.

The review languages come from `translation` in `factory.yaml`. See [Review languages](CONFIGURATION.md#review-languages).

## Epics

Add the label `factory` to the issue. The plan agent decides: one story gives a usual task, more stories give an epic. An epic does this:

1. The plan agent splits the issue into stories. You review the plan on the epic page, as a spec: the page shows the open questions of the plan agent and the answer form. **Approve** starts the epic. With `epic.planApproval: questions` (the default), a plan with no open questions starts with no review, and a plan with open questions waits for your answers or for the timeout. With `auto`, no plan waits.
2. The factory creates the branch `<branchPrefix>/epic-<issue>` (`factory/epic-<issue>` by default). Each story is a task with its own spec, code, review, and QA. The stories start when their dependencies are merged. The specs of the stories are approved automatically (`epic.storySpecApproval`).
3. The factory merges each story into the epic branch.
   A story gets no PR of its own: GitHub shows only the epic branch and the final PR. A story with open blocking findings gets a PR to the epic branch and waits for you (`epic.storyPr`).
4. When all stories are merged, the factory opens one PR from the epic branch to the target branch of the epic (the default branch, when the epic has none). Its description has the summary of the plan and a table of the stories. Each `with` repository with new commits gets its own final PR. You review and merge it. Use a merge commit: the history keeps the stories, and one revert removes the epic. **Request changes** starts a fix story on the epic branch.

The epic page shows the progress, the cost, and two tabs:

- **Plan**: a graph of story cards. A card shows the state, the cost, and the time of the story. A story that did not start shows why it waits: `after <keys>` (dependencies), `area busy: <areas> (<key>)` (a running story has a common area), or `story limit: <n> running`. Hover on a card to see its dependencies.
- **Timeline**: a row for the epic and a row for each story. A green bar is the work of an agent, a striped bar is a wait for a person, which includes an open PR that is ready for review, and a gray bar is the queue. A long period with no work is a short striped column with its length.

The task page of a task with more than one run, or with a wait for a person (this includes the wait for the PR review), has a **Timeline** section: the state log and a row for each role with a bar for each run.

On the board, "Needs you" shows each story that waits for you as a separate card. The table groups the stories under their epic. Click the chevron to hide or show them.

If a story ends with no merge, or the default branch has a conflict with the epic branch, the epic waits in **Epic blocked**. Select an action on the epic page:

- **Restart**: the story starts again from the epic branch.
- **Skip**: the story counts as done, and the dependent stories can start.
- **Retry sync**: you fixed the conflict by hand, and the factory runs the sync again.
- **Resolve by agent**: a sync story merges the target branch and resolves the conflict or the failed check.
- **Replan**: the plan agent writes a new plan with your reason. The merged, running, and skipped stories do not change.

See [Epics](PIPELINE.md#epics) in PIPELINE.md.

If the code agent finds a blocking problem in the spec, the task waits in **Needs spec change**. Select **Change the spec** or **Continue** with an instruction. **Cancel** ends a task in each state that is not final. The branch and the PR stay.

## The check of the base branch

While the agent writes the first spec, the factory runs the check on the base commit with no agent (setting `baselineCheck`, see [Baseline check](PIPELINE.md#baseline-check)). If it fails, the task stops only after the approval of the spec: it goes to **Failed** at the step `baseline`, and the agent does not start. The error names the base branch and shows the findings and the last log lines: the cause is the base branch, not the agent. Fix the base branch, then click **Retry**: the factory runs the check again and starts the code run when it passes. **Cancel** ends the task. Other tasks on the same base commit use the stored result and run no check.

The error "The check of the base branch did not run" is different. The check script did not run: the prepare script failed, a secret is missing, or the time limit of the step passed. The error shows this cause. Correct the cause (the prepare script, the secrets in `factory.yaml`, or the time limit), then click **Retry**. The factory stores no result for this case, so it does not stop other tasks on the same commit: each of them runs its own check. Thus the factory uses only the result of a check that ran.

If the setup of a workspace does not end in the limit of the runner (`setupMinutes`), the factory starts the step again one time by itself. After a second limit, the task goes to **Failed**. The error names the runner and the phase of the setup. **Retry** starts the step again.

The first run of an environment with a `dockerfile` on a runner host builds the image, so it takes longer. The run log shows the output of the build. A failed build is an infrastructure error: the error has the name of the template and the last lines of the output, and the agent does not start. A build above `imageBuild.maxMinutes` follows the rule of the setup limit: one more try.

A run that waits with "Low disk space on <runner>" starts when the host has free space again. The factory removes its caches by itself. If the run continues to wait, remove other data from the host or make its disk larger. On a runner on demand, the run does not wait: the factory stops the VM, and the run ends with the error "The disk of the runner <runner> is full".

If a run ends with an infrastructure error (for example, the runner or Docker does not answer), the factory starts the step again after 10 seconds, and after a second error after 60 seconds. After the third error, the task goes to **Failed** with the last error. A restart of the factory does not use these 3 attempts. **Retry** gives 3 attempts again. This applies to the agent steps, the sync of a branch, and the check of the base branch.

## Failed checks in a PR round

With `prChecks` not `off` (the default is `auto`), a **Request changes** review on a PR also gives the failed CI checks of the PR head commit to the agent. You do not copy the CI errors into the review. The agent gets the review, and the failed checks with their errors, files, and lines, and it must fix the cause. A round with a failed check always runs the code agent, also when the review asks for no code change. See [CI failures in a PR round](PIPELINE.md#ci-failures-in-a-pr-round).

## PR checks and CI rounds

With `prChecks` not `off`, a task shows "PR checks" after each push and waits for the CI checks of the PR. It shows "PR ready" only when the checks passed, when the PR has no checks at the first read (it then goes to "PR ready" at once), or when the wait is over (the note names the pending checks).

- A failed check starts a **CI round** with `prChecks: auto`: the code agent gets the CI errors, and the task waits for the checks again. A limit (`maxCiRounds`) stops the loop.
- With `prChecks: button`, or at the limit, the task shows "PR ready" with the badge "Failed checks: …". The button **Fix checks** starts one CI round.
- The list "PR reviews" on the task page shows a CI round with the label "CI round" and the failed checks. CI rounds do not count against `maxPrRounds`.
- See [PR checks and CI rounds](PIPELINE.md#pr-checks-and-ci-rounds).

## The task branch

The agent container gets no GitHub token of a repository. Only a Copilot CLI agent gets its Copilot token, which has only the permission "Copilot Requests" (see [SECURITY.md](../SECURITY.md)). The factory keeps a Git mirror of each repository in its data volume. The mirror is a cache: the factory keeps a copy of each task branch in the [object store](CONFIGURATION.md#object-store). It gives the container a `git bundle` and takes the new commits back as a bundle. Then the factory pushes the task branch `<branchPrefix>/<issue>` (`factory/<issue>` by default) itself.

Do not push to the task branch. The factory owns it. If you push to it, the factory does not push, and the task goes to `failed`. **Retry** overwrites the branch and removes your commits. **Cancel** keeps them. The merge commits of **Update branch** on GitHub are an exception: the factory keeps them. To ask for a change, write a comment in the dashboard or a comment on the PR.

When the factory cannot restore a task branch (for example, its bundle is not in the object store), the task fails. The error names the repository, the branch, and the commit. The factory does not start again from the base branch. Put the bundle back in the store and click **Retry**, or cancel the task and make a new issue.

## The target branch

By default, a task starts from the default branch of the repository, and its PR goes to it. To use another branch, write it on the issue before the factory starts the task:

- GitHub: add the label `base:<branch>`, for example `base:de-master`. The prefix is `github.branchLabelPrefix` (a repository can set its own).
- Jira: set the field that `jira.branchField` names.

The factory checks the value when it starts the task. The value must match `branches` of the repository (the default branch is always permitted), and the branch must exist. If the issue has two or more branch labels, or the value is not correct, the factory starts no task and writes one comment in the issue. Correct the issue: the next poll starts the task.

The factory keeps the branch at the start. A change of the label or the field after the start does nothing. The task page shows "Target branch" when the task has one. The task branch starts from it, **Update branch** and the sync merge it, and the PR goes to it. The pipeline, the check, and the prepare script still come from the default branch.

## Reports page

The **Reports** page shows the flow of the tasks for all repositories or for one repository. It does not count the stories of an epic: the epic is the unit.

- The period has a start and an end. Each one is a date (`2026-11-01`), a date and time (`2026-11-01T09:30`), a time before now (`-14 days`, `-2 months`, `-3w`, `-12h`, `-1y`), `today` (the start of the day for the start, now for the end), `now`, or empty for now. The units are `h`, `d`, `w`, `mo`, and `y`, and their full names. "m" is not a unit. With no start, the page uses `reports.defaultFrom` of `factory.yaml`. The URL keeps the repository and the period.
- **Lead time**: from the label on the issue (the time from GitHub) to the merge of the PR, for the PRs that merged in the period. It has two parts: from the label to `pr_ready`, and from `pr_ready` to the merge. A PR that closes with no merge is a separate count.
- **Spec review wait**: from `spec_review` to the next state, for the waits that ended in the period. The page also shows the specs that wait now, with a link to the Board.
- **Spec rework**: the new spec runs of the period by their cause: "Request changes", "Change the spec", a retry after a failed spec run, and the PR review triage. The first spec run, a retry after **Stop**, and the automatic Mermaid fix are not rework.
- The times show the median and the maximum. **Slowest** lists the longest lead times of the period, with a link to each task.
- **Trend**: the median of the two parts of the lead time in buckets of 1 day (a period up to 14 days), 7 days (up to 183 days), or 30 days.
- **Where the time goes**: the sum of the time in each stage (queue, spec, code with review, QA, and the wait for the CI checks, spec review, blocked, PR review) for the tasks that merged in the period. "PR review" is only the wait for a person (`pr_ready`). A task from before the state log has no stages.
- **Rework per task**: for the tasks that merged in the period (an epic is one task), the mean, the median, and the maximum of: the spec iterations (the first spec run and each "Request changes" or retry after a failed spec run; the share approved at the first run), the returns from the code step to the spec (`needs_spec_change`), the fix rounds of the code step (all PR rounds together, by cause: a blocking finding of review or QA, or a failed check; the fix rounds of the stories count for the epic), and the PR rounds. It also shows the PR rounds that started in the period by kind (code, spec, reply only, conflict, failed check, no route), and the share of tasks with no rework (1 spec iteration, no return, no fix round, no PR round). A task from before the state log is not in the spec iterations, the returns, and the no-rework share.
- **Cost**: the cost of all runs that started in the period, and the median, the maximum, and the sum of the cost of a merged PR (with the stories of an epic).

## API tokens

A tool that is not a browser (the [MCP server](MCP.md), a script, a remote agent) reads the API with a token. Tokens exist only when the factory has a login (`authProviders`). With no login, the API needs no token.

1. Open the user menu and select **API tokens**.
2. Select **New token**. Give a name, select the repositories, and select the lifetime. The lifetimes are `apiTokens.dayChoices` (default 7, 30, 90, or 365 days) and **Never** if `apiTokens.neverExpires` is `true`. See `apiTokens` in [Other settings in `factory.yaml`](CONFIGURATION.md#other-settings-in-factoryyaml).
3. Copy the value (`aif_...`). The page shows it only one time.

- A token is read-only, also when you are an admin. It can send only `GET` requests to `/api/`. It reads the tasks, the runs, the logs, and the flow report of its repositories, the list of its repositories, and the list of all runners. It cannot read the settings or the API tokens, and it cannot change a setting or approve a spec.
- A token can see a repository only while your roles still give you access to it.
- **Edit** changes the name and the repositories of a token. The value and the expiry stay the same, so the tools continue to work. You can edit only your own tokens.
- **Regenerate** gives a new value and stops the old one at once. You select the lifetime and the repositories again.
- If a repository of the token is removed from the factory, or you have no more access to it, **Edit** and **Regenerate** do not select it. The dialog names it, and the save or the regeneration removes it from the token. **Cancel** changes nothing. If the repository is available again later, select it again. If no repository is available, select a minimum of one.
- An expired token stays in the list until you delete it. A user can have at most `apiTokens.maxPerUser` tokens (default 10). An admin sees and can delete all tokens.
- A token with no expiry stays valid until you or an admin delete it. To forbid new tokens with no expiry, set `apiTokens.neverExpires: false`. The existing tokens continue to work.
- A change of `FACTORY_SESSION_KEY` stops all tokens.

## Email notifications

The factory can send an email when a task needs a person. An admin turns this on with `notifications.email` (see [Email notifications](CONFIGURATION.md#email-notifications)). Each user chooses the repositories.

**Profile page.** Open **Profile** in the user menu.

- The email address field shows your saved address. If you saved none, it shows the `email` of your login. The factory sends email only to a saved address, so select **Save**.
- Each repository that you can view has a switch "Send email notifications".
- **Save** stores the address and the switches in one request.
- When email is off in `factory.yaml`, the page shows a notice. You can still save the profile.
- With no login, all users share one profile.

**Bell.** The task page has a bell next to the repository name (`owner/repo#N`) at the top. The tooltip is "Email notifications for owner/repo".

- A ringing bell: you get emails for the repository of the task. A crossed bell: you do not.
- A click subscribes or unsubscribes.
- With no saved address, a click opens the Profile page.
- When email is off in `factory.yaml`, the bell is disabled, and the tooltip tells why.

## Settings page

An admin opens **Settings** in the menu to edit `factory.yaml` in the browser. **Check** shows the errors, the changed keys, the keys that need a restart, and the variables that are not set. **Save and apply** shows a diff and asks for a confirmation. If another person saved first, the page tells you and offers to load the new file. **Reload from file** reads the file again. See [Apply a configuration change](CONFIGURATION.md#apply-a-configuration-change) for when a change applies. The list of saved copies lets you open an old version and load it into the editor. With no login providers, each user is an admin.

With `FACTORY_CONFIG_READONLY=true` (the Kubernetes chart sets it), the page cannot save: it has a **Copy** button in place of **Save and apply**, and no list of saved copies. **Check** and **Reload from file** still work.

The page has two tabs. **Config** (`/settings`) is the editor above. **Tools** (`/settings/tools`) shows the locks of the tools. A lock fixes the exact version and the checksums of a tool for a version text, for example `zulu-21`. Each signed-in user can read the table. Each row shows the tool, the version text, the exact version, the checksum of each platform, who locked it, and when. **History** shows the replaced locks of a row, newest first.

An admin sees **Re-lock** on each row with a short version text. It asks mise for the newest matching version on a runner and replaces the lock. **Re-lock all floating** does this for all rows with a short version text. Each button asks for a confirmation. The request waits for a free runner slot and can take some minutes. A **Re-lock** always writes a new lock, also when the version did not change. The old lock stays as history, and the new lock has the name of the admin. The next run of each task, also a task in progress, uses the new lock. The buttons also work with a read-only `factory.yaml`. A row with an exact version has no **Re-lock**.
