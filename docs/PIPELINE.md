# Pipeline configuration

Each target repository can configure its pipeline in `.ai-factory/pipeline.yaml`. This document tells which settings the file can change and which settings it cannot change.

## How the factory reads the file

- The factory reads the file only from the default branch of the repository. A change of the file in a task branch has no effect.
- The file is the highest of the [pipeline layers](#pipeline-layers). It changes only the keys that it sets. All other keys keep the values of the lower layers.
- If the file does not exist, the repository uses the lower layers only.
- The factory rejects a key that it does not know. It does not ignore it.
- The "Repositories" page of the dashboard validates the file and shows the errors.

The source of truth is the schema in `apps/factory/src/pipeline/schema.ts`: `PipelineFile` for the file, `PipelineLayer` for a layer in `factory.yaml`. If this document and the schema are different, the schema is correct.

## Pipeline layers

The factory merges four layers, from low to high:

1. `pipeline` in `apps/factory/factory.defaults.yaml`: the [default pipeline](#default-pipeline).
2. `pipeline` in `factory.yaml`: the pipeline of all repositories of this factory.
3. `pipeline` of the repository in `repositories` of `factory.yaml`: the owner of the factory changes one repository with no commit in it.
4. `.ai-factory/pipeline.yaml` of the repository.

Layers 2 and 3 have the same keys as this file, with no `version`. The merge rules are the same as for `factory.yaml`: an object merges key by key, and a list, a text, a number, or `null` replaces the value below.

```yaml
# factory.yaml
pipeline:
  specApproval: questions
  steps:
    code: { maxMinutes: 90 }      # model and maxCostUsd stay from factory.defaults.yaml
repositories:
  - repo: your-org/edge-tools
    app: personal
    pipeline:
      specApproval: manual        # this repository only
```

- A lower layer can set `check.maxMinutes` or `prepare.maxMinutes` with no `run`. A higher layer that sets only `run` then gets this time limit. In `.ai-factory/pipeline.yaml`, `check` and `prepare` must have `run`.
- The agent of a step: `agent` of the step in layer 3 or 4, else `agent` of the repository in `factory.yaml`, else `agent` of the step in layer 2, else `agent` of the factory.
- The task keeps the merged pipeline. A change of a layer has an effect only on the next tasks. Exception: each **Retry** and each new round (a fix round, a round after an answer to a blocked step, a round after a spec change, a PR round) read the check and prepare scripts again from the default branch (the text, the path, and the time limit). The other settings do not change. If the factory cannot read them (for example, `check.run` names a script that does not exist), **Retry** keeps the task in `failed` with the error, and the next **Retry** tries again. A new round uses the earlier scripts, and the log of its code run has a warning with the error. When the text of a script changes, the factory forgets which branch tips passed the old check. Each script keeps the short commit of its read: the log and the task page show `<path>@<commit>`. A check that appears in a task that started with no check does not run in that task.

## Limits of factory.yaml

`pipelineLimits` in `factory.yaml` gives the highest values of the pipeline of each repository. The factory compares them with the pipeline after the merge of all layers. A value above its limit gives an error:

- A layer in `factory.yaml`: the factory does not start.
- `.ai-factory/pipeline.yaml`: the task fails with the error, and the "Repositories" page shows it.

```yaml
# factory.yaml
pipelineLimits:
  maxFixRounds: 5
  steps:
    code: { maxMinutes: 120, maxCostUsd: 10 }
repositories:
  - repo: your-org/big-repo
    app: personal
    pipelineLimits:
      steps: { code: { maxCostUsd: 30 } }   # this repository only. maxMinutes stays 120.
```

| Key | Meaning |
|---|---|
| `maxFixRounds`, `maxSpecChanges`, `maxPrRounds`, `maxConflictRounds` | The highest round limits. |
| `check.maxMinutes`, `prepare.maxMinutes` | The highest time limits of the scripts. |
| `steps.<step>.maxMinutes`, `steps.<step>.maxCostUsd` | The highest time and cost limits of one run of the step. |
| `epic.maxParallelStories`, `epic.maxConflictRounds` | The highest settings of an epic. |

- The keys have the same paths as in the pipeline.
- `null` is the default: only the limits of the schema apply, for example `maxFixRounds` 10 or less.
- The `pipelineLimits` of a repository merges over `pipelineLimits` of the factory, so a repository can have higher or lower limits.

## Default pipeline

`pipeline` in `apps/factory/factory.defaults.yaml` gives the default values. The tables below show them too. There is no check and no preparation: the factory runs no project script.

## Settings

### Top level

| Key | Values | Default | Meaning |
|---|---|---|---|
| `version` | `1` | — | The version of the file format. Necessary. |
| `specApproval` | `manual`, `auto`, `questions` | `questions` | `manual`: a person approves each spec in the dashboard. `auto`: the factory continues with no review. `questions`: the factory approves a spec with no open questions. See [Open questions](#open-questions). |
| `questionTimeoutMinutes` | An integer from 0 to 10080 | `180` | Only for `questions`. The time that the factory waits for the answers. After this time, it takes the recommended options. `0`: wait with no limit. |
| `specPath` | A relative path | `docs/specs/{issue}-{slug}.md` | The path of the spec file in the repository. See [specPath](#specpath). |
| `commitSpec` | `true`, `false` | `true` | `false`: the factory commits no spec file and no epic plan file, for each kind of task. The spec stays in the factory database and on the task page, and the agents get it as `in/spec.md`. The PR shows the spec version and the task page link. A task that started before this setting has `true`. |
| `baselineCheck` | `true`, `false` | `true` | `true`: the factory runs the prepare script and the check on the base commit, with no agent, at the same time as the first spec run, and it reads the result before the first code run. If the check fails, the task stops in `failed` before the agent and names the base branch as the cause. If the check cannot run, the task also stops in `failed` with the real cause. The factory keeps the result of a check that ran for each repository and base commit, so other tasks on the same commit do not run it again. It runs once for each task, also for a story of an epic (with the epic branch as the base). It does nothing when the pipeline has no check. A task that started before this setting has `false`. |
| `withSelection` | `all`, `spec` | `all` | `all`: each run gets all `with` repositories. `spec`: the spec and plan agents get all of them and write `out/repos.json`, a JSON array of `path` values. The factory stores the list with the spec version. A person can change it with checkboxes at the approval. The later runs get the approved list, the repositories with `always: true`, and the repositories that already have commits of the task. A run with no list (no file) gets all repositories. See [Repository selection](#repository-selection). A task that started before this setting has `all`. |
| `history` | `full`, `shallow` | `full` | `full`: each run gets the full Git history of each repository. `shallow`: each run gets only the commits from the newest commit that all refs of the run share (the base branch, the task branch, the default branch of a story, and for a spec or plan run the last spec base) up to the branch tips. Merge, `git diff origin/<base>...HEAD`, and the return of new commits work. `git log` and `git blame` show no older commits, and the container has no tags. A build that reads old history or tags (for example `git describe`) can fail with `shallow`. When there is no shared commit, or the short history is not smaller, the run gets the full history and the log has `Full history: <reason>.`. A task that started before this setting has `full`. |
| `maxFixRounds` | An integer from 0 to 10 | `3` | The maximum number of fix rounds. A fix round is one more code run after a blocking finding. See [Round limits](#round-limits). |
| `maxSpecChanges` | An integer from 0 to 10 | `3` | The maximum number of spec changes after the code agent reports a blocking problem in the spec. After the last change, only **Continue** or **Cancel** is possible. |
| `maxPrRounds` | An integer from 0 to 10 | `3` | The maximum number of PR rounds. A PR round starts after a "Request changes" review of the PR. See [PR rounds](#pr-rounds). |
| `maxConflictRounds` | An integer from 0 to 5 | `2` | The maximum number of conflict rounds before one push of a usual task. A story of an epic uses `epic.maxConflictRounds` for its sync and its merge. See [Sync with the base branch](#sync-with-the-base-branch). |
| `prConflict` | `button`, `auto` | `button` | The conflict round of a PR that waits in `pr_ready`. `button`: a person clicks **Resolve conflicts**. `auto`: the factory starts the round when it sees the conflict. See [Sync with the base branch](#sync-with-the-base-branch). |
| `prClosedDays` | An integer from 1 to 90 | `14` | After a close of the PR with no merge, the task waits this number of days for a reopen. |
| `prChecks` | `off`, `button`, `auto` | `auto` | The CI checks of the PR. `off`: "PR ready" at once after a push, and the factory reads no CI result. `button`, `auto`: after each push the task waits in `pr_checks` for the checks. A failed check starts a CI round (`auto`) or waits for **Fix checks** (`button`). A "Request changes" round also gives the failed checks to the agent. See [PR checks and CI rounds](#pr-checks-and-ci-rounds). A task that started before this key existed keeps `off`. |
| `maxCiRounds` | An integer from 0 to 10 | `2` | The maximum number of automatic CI rounds. CI rounds do not count against `maxPrRounds`. At the limit, the task goes to `pr_ready` with the failed-check mark, and **Fix checks** gives one more round. |
| `prChecksIgnore` | A list of texts | `[]` | The exact names of the checks and the commit statuses that the factory ignores. |
| `prChecksTimeoutMinutes` | An integer from 1 to 1440 | `60` | The time that a task waits in `pr_checks` for the end of the checks. Then it goes to `pr_ready` with a note that names the pending checks. |
| `prChecksNoCheckMinutes` | An integer from 1 to 60 | `5` | After the push, the factory reads the checks once. A PR with no check goes to `pr_ready` at once, with a note. This is the time that the task waits when the poller later reports no check. |
| `check` | An object | No check | The project check after each successful code run. See [check](#check). |
| `prepare` | An object | No preparation | The preparation of the workspace before each run, but not before a `triage` run. See [prepare](#prepare). |
| `epic` | An object | See [Epics](#epics) | The settings of an epic and its stories. See [Epics](#epics). |
| `steps` | An object | — | The settings of the steps. See [steps](#steps). |

### Repository selection

The setting `withSelection` is for a task with `with` repositories. See [A task in more than one repository](CONFIGURATION.md#a-task-in-more-than-one-repository).

- `all`: each run gets all `with` repositories.
- `spec`: the spec step and the plan step get all `with` repositories. The prompt lists them with `path`, `repo`, and a description. The description is `with[].description` in `factory.yaml`, or the GitHub description of the repository. The spec agent writes `out/repos.json`: a JSON array of `path` values, for example `["api", "web"]`. With no file, the task needs all repositories. A name that is not a `path` of a `with` repository fails the run, and the error tells the correct names. The factory stores the list with the spec version.
- At the approval, the spec review page shows a checkbox for each `with` repository. A person can change the list. An approval with no person (`auto`, `questions` with no open question, or a timeout) takes the list of the agent.
- A plan of an epic can have `repos` for each story in `out/plan.json`: the `path` values that the story needs. A story with no list from the agent and no list from a person takes the `repos` of its story. An unknown name is a plan error. The plan page has no checkboxes.
- After the approval, each code, review, QA, and PR-review run gets: the approved list, the repositories with `always: true` in `factory.yaml`, and the repositories that already have commits of the task. A task with no approved list (`null`) gets all repositories. The run log has one line for each repository that is not in the run. The sync with the base branch, the epic branch, and the PR step do not change: there is one PR for each repository with new commits.
- A task that started before this setting keeps all repositories.

#### A missing repository: `needs_repos`

With `withSelection: spec`, an agent of the role `code`, `review`, `qa`, or `triage` can ask for a `with` repository that is not in its run. The prompt tells about this only when at least one `with` repository is missing. It lists them with `path`, `repo`, and the description.

- The agent writes the `path` values to `out/repos.json` (a JSON array, for example `["api"]`) and `"outcome": "needs_repos"` to `out/result.json`. The agent must ask before it changes code: the factory keeps no commits and no notes of this run.
- The factory adds the paths to the repositories of the task, and runs the same step again with the same round. The step restarts one time for each pass of its phase. In a review and QA phase, only the step that asked runs again.
- The restart is not a new round: the round counters and the limits do not change. The task state does not go to `failed`.
- A second `needs_repos` of the restarted run sets the task to `failed`: `<step>: the agent asked again for repositories (<paths>) after a restart. Only one restart is permitted for each run.` After a retry by a person, the step can restart one time again.
- A wrong request fails the run with an error: the role cannot ask, `withSelection` is `all`, `out/repos.json` is missing or is not a JSON array of strings, a name is not a `path` of a `with` repository (the error lists the correct paths), or each name is already in the run.
- If another step of the same phase fails at the same time, the phase fails. The factory still adds the repositories, so that a retry gets them.

### Open questions

The plan agent of an epic writes its open questions in the same way, and the plan goes through the same flow with `epic.planApproval` in place of `specApproval`. The spec agent writes the open questions of each spec version to `/work/out/questions.json`: at most 10 questions. Each question has 2 to 5 options and one recommended option. The spec text follows the recommended options. The dashboard shows the questions above the spec in all modes.

With `specApproval: questions`:

- No open questions: the factory approves the spec and starts the code step. No person takes part.
- Open questions: the task goes to `spec_review`. The person selects an option or writes an own answer for each question.
  - All answers are the recommended options, and the review has no open comments: the factory approves the spec.
  - Another answer: the answer becomes a comment, and the agent writes a new spec version. The rules apply again to the new version.
- No answer in `questionTimeoutMinutes`: the factory takes the recommended options and approves the spec. If the review has open comments, it does not approve the spec. The spec then waits for a person with no limit.
- The questions file is missing or not correct, or a Mermaid error remains after the automatic fix: the spec waits for a person with no limit, as in `manual`.

The PR shows the answers and how the spec was approved.

### Round limits

When the task gets to `maxFixRounds` and a blocking finding remains:

- A finding of the review or the QA: the factory opens a draft PR.
- A finding of the check or of the factory (for example, a change of a protected file): the task fails. **Retry** gives one more fix round.

After the approval of a new spec (**Change the spec**), the fix round count starts again from 0.

### PR rounds

After the PR, the task waits for the merge, the close, or a review with the state **Request changes**.

- A "Request changes" review of a person with the role `OWNER`, `MEMBER`, or `COLLABORATOR` starts a PR round. A review of a Bot does not start a round. The factory ignores the reviews of other people. With `authors: any` of the repository in `factory.yaml`, a review of each author starts a PR round. See `repositories[].authors` in [Other settings in `factory.yaml`](CONFIGURATION.md#other-settings-in-factoryyaml).
- The reviews come from all PRs of the task: the lead PR and the PR of each `with` repository. For a PR in a `with` repository, the role in that repository decides. The merge and the close come only from the lead PR.
- If the task has the conflict mark of the poller (the badge "Conflict with <base>"), the PR round starts with the sync with the base branch, before the triage. The task page shows the step `sync` with its note. The factory saves the result with the PR round, and `pr-review.json` gets the field `sync` (see [Triage of the PR review](#triage-of-the-pr-review)). With no conflict mark, the round has no sync before the triage. A PR round of a story of an epic has no sync before the triage, also with the conflict mark: the story syncs with the epic branch after its review and QA, before its merge. A PR round of the final PR of an epic always syncs the epic branch with the default branch, and then a fix story does the remarks (see [Epics](DECISIONS.md#epics) in DECISIONS.md).
- First the step `triage` gives each remark (a review text or a thread) a kind: `code`, `test`, `spec`, or `no_change`. See [Triage of the PR review](#triage-of-the-pr-review).
- Route `code`: the code step gets the review text, the open review threads, and their kinds. The spec does not change. Then review and QA run, with the fix rounds of `maxFixRounds`. The factory pushes to the same branch and PR.
- Route `spec`: the spec step writes a new spec version first. The rules of `specApproval` apply. Then the code step, review, and QA run as in the route `code`.
- After a sync before the triage with a conflict, the first code run of the round (route `code` or `spec`) also gets the merge instruction of a conflict round.
- Route `reply`: no code step and no push. The factory posts the replies of the triage: a thread reply in its thread, and the answer to a review text in the comment of the round, under a quote of the question.
- After the push or the replies, the factory replies in each thread, writes one comment on the PR, and requests a review again from the reviewer.
- "Approve" and "Comment" reviews start nothing.
- A new review at `maxPrRounds` puts the task in `failed`. **Retry** gives one more PR round.
- A close with no merge: the task goes to `pr_closed`. To continue, reopen the PR in `prClosedDays` and select "Request changes". After this time the task ends.
- If a person pushed to the task branch, the factory does not push. The task goes to `failed`. **Retry** overwrites the branch. **Cancel** keeps it.
- Route `reply` after a sync before the triage with a clean merge: the round does not stop at the replies, because the merge commit must get to GitHub. It continues as the conflict round of a waiting PR: the sync again, the check, and the push. The push of the PR round posts the replies. A failed check gives a fix round. The round writes no comment of a conflict round. After "No new commits", the route `reply` has no push, as before.
- A PR round with a sync before the triage counts once against `maxPrRounds`. A conflict of the sync before the triage does not count against `maxConflictRounds`.
- A task that was in a PR round before this version has no sync before the triage in that round.
- The conflict round of a waiting PR (see [Sync with the base branch](#sync-with-the-base-branch)) is not a PR round. It does not count against `maxPrRounds`.

### Baseline check

When `baselineCheck` is `true`, the factory checks the base commit once for each task. The check starts together with the first spec run, after the spec run has its runner slot. With `epic.autoSplit`, it starts after the split run, and only when the task does not become an epic. The factory reads the result before the first code run. It runs the prepare script and the check script on the base commit (the default branch, the target branch, or the epic branch of a story) in the container, with no agent. The run has the step name `baseline` on the task page. `FACTORY_STEP` is `baseline` for the check script and `sync` for the prepare script.

- The early check does not change the state of the task and does not stop the spec, the review, or the approval. If it still runs at the approval, the task waits for it in the step `baseline`. If the early check still has an error after its attempts, the factory runs the check again before the code run.
- If the base branch moved after the early check, the factory runs the check on the new commit before the code run.
- **Cancel** and **Stop** also stop the early check. After a **Stop** at the step `baseline`, **Retry** runs the check.
- The time limit of the step starts when the run has a runner slot.
- The factory keeps the result only when the check script ran on the base commit. A task on the same commit uses the stored result and runs nothing. A stored failed result also stops the task. A check script that goes above `check.maxMinutes` ran and failed.
- If the check fails, the task goes to `failed` with step `baseline`. The error says "The check fails on the base branch before any change of the agent", and gives the base branch, the findings, and the last log lines. No agent runs, and no fix round starts.
- The check did not run when the prepare script fails, when a secret is missing, or when the time limit of the step passes. The factory stores nothing and stops only this task in `failed` with step `baseline`. The error says "The check of the base branch did not run", and gives the base branch and the cause. **Retry** runs the check again. A task on the same commit runs its own check.
- **Retry** ignores the stored result, reads the base branch again, and runs the check again. A pass starts the code run.
- A spec change, a fix round, a conflict round, and a PR round do not run it again.
- The step is skipped when the pipeline has no check or the code agent does not use a repository.

### Sync with the base branch

Before each push of a usual task (the first PR and each PR round), when review and QA have no blocking finding, the factory merges `origin/<base>` into the task branch. It does this in its own Git mirror, with no agent. It never rebases and it does not use `--force` for the sync.

- The sync does each repository of the task that has a task branch: the main repository and each `with` repository.
- The result is one of these. The task page shows it in the note of the step `sync` and in the note of `pr_ready`:
  - "The base branch has no new commits.": no change. If the tip has no passed check, the note adds "The tip has no passed check." and the check runs.
  - "Merged <base> with no conflict": a merge commit with two parents (first the old task tip, then the base tip).
  - "Conflict with <base> in <files>": no repository is merged, and no push occurs. A task with `with` repositories names each repository.
- A conflict gives a conflict round: one more code run with the conflict round rule in the code contract. The rule names the base branch: run `git merge origin/<base>`, resolve each conflict, keep the behavior of the spec and of the base branch, run the check, and commit the merge. The rule has priority over the project rules (`extraInstructions`). `/work/in/instruction.md` contains the note of the sync. Then the factory findings (the check), review, QA, and the sync run again before the push.
- A conflict round with no new commit cannot remove the conflict. The factory does not run the factory findings, review, and QA for it. The sync runs at once and finds the conflict again: the next conflict round, or `failed` at the limit. The error then tells that the last conflict round had no commit. If a person merged the base branch on GitHub ("Update branch"), the sync is clean.
- A conflict round is not a fix round: it does not count against `maxFixRounds`.
- `maxConflictRounds` limits the conflict rounds before one push. The count starts again at 0 at the first PR, at each PR round, and after a spec change. A conflict at the limit puts the task in `failed` with the step `sync`. **Retry** gives one more conflict round. With `0`, the first conflict puts the task in `failed`.
- After a merge, if the pipeline has a `check`, the factory runs a check-only run in one workspace: the repository setup, the prepare script (`FACTORY_STEP` is `sync`), and the check. No agent process runs. The run shows on the task page as the step `sync`. With no `check`, the factory pushes the merge commit with no run.
- A failed check (or a failed prepare script) gives a usual fix round of the code step with the check findings, limited by `maxFixRounds`. Then check, review, QA, and the sync run again before the push. At the limit the task goes to `failed`. **Retry** gives one more fix round.
- The factory records the last tip of the task branch on which the check passed (the checked tip), for each repository. It is set after a code run with a passed check and after a passed check-only run. A branch that has the base and a tip equal to the checked tip gives "The base branch has no new commits." and runs no check. A branch that has the base and another tip (for example, after a retry of the sync) runs the check.
- If the fix round makes no commit, the tip is still the same. The check of the fix round checked it, so the next sync runs no check.
- A PR round with a conflict mark runs the check-only run one time. A passed check lets the push follow with no second check. A failed check gives a fix round.
- "Update branch" on GitHub: the factory takes the merge commits of the base branch that a person added to the remote task branch ("Took the merge of <base> from GitHub."). The check runs on the new tip. The push contains them. Other commits of a person stop the task as before.
- The check-only run has no outputs of a code run, for example no `/work/out/evidence.md`. The check gets `FACTORY_STEP=sync`, so it can skip a gate that needs the work of the agent.
- A draft PR at the round limit has no sync.
- A story of an epic runs the sync after its code and checks, before its merge into the epic branch. The base is the epic branch. The rules are the same as for a usual task: the check runs after a merge, a conflict gives a conflict round, and a failed check gives a fix round. A conflict counts against `epic.maxConflictRounds`.
- The merge of a story accepts only a story tip that contains the current tip of the epic branch. If the epic branch moved, the story runs the sync again. This is not a conflict round.
- The epic branch gets the target branch (the default branch, when the epic has none) with the same sync, in the factory copy of all repositories. A conflict in one repository moves nothing, and the note names the files. A new merge gets the check, and the factory pushes it only after a passed check. A failed check pushes nothing, and the epic is in `epic_blocked` ("Retry sync", "Resolve by agent"). The factory does not use the GitHub merge API for this.
- The final PR of an epic has a conflict round: **Resolve conflicts**, or `prConflict: auto`, runs the sync of the epic branch. A clean checked merge is pushed and the PR waits in `pr_ready` again. A conflict or a failed check gives `epic_blocked`.
- A task that started before this version continues with no sync until it gets to a push for the first time after the update.
- An epic that runs at the update of the epic sync must be done before the deploy: its workflow history changed.
- A task that pushed a branch with a conflict before the conflict round continues as before until it gets to its next sync after the update.

A PR that waits in `pr_ready` can get a conflict when other PRs merge. The task page then shows the badge "Conflict with <base>". A usual task can get a conflict round of the waiting PR:

- With `prConflict: button`, a person clicks **Resolve conflicts** on the task page. With `prConflict: auto`, the factory starts the round when its poll sees the conflict.
- The round starts with the sync, with no code run. "No new commits": no push and no comment, and the task waits in `pr_ready` again. A clean merge: the check runs, then the push. A conflict: a conflict round, limited by `maxConflictRounds`. A failed check: a fix round, limited by `maxFixRounds`. After each code run, the factory findings, review, QA, and the sync run again before the push.
- The round has no spec step and no triage. It is not a PR round.
- After the push, the factory writes one comment on each pushed PR: the base branch, the short SHA of its merged commit, and the files that had conflicts in the round (or no conflicts). Then it clears the conflict mark. If GitHub still reports a conflict, the next poll sets the mark again.
- A story of an epic and the final PR of an epic have no such round.
- A "Request changes" review of a PR with the conflict mark starts a PR round with the sync before the triage (see [PR rounds](#pr-rounds)), not a conflict round.

### PR checks and CI rounds

With `prChecks` not `off`, a task goes to `pr_checks` ("PR checks") after each push to its PR: the first PR, a PR round, a conflict round, a CI round, and the final PR of an epic. A story PR inside an epic does not wait. The label is `factory-pr-checks`.

- The poller reads the check runs and the commit statuses of the head commit of each PR of the task. It does not count the checks in `prChecksIgnore` and the check runs of its own GitHub App. It tells the workflow `passed`, `failed` (with the names), `pending`, or `none`, only when the result changes. A failed read gives a warning and no result.
- `passed`: the task goes to `pr_ready` with the note "The CI checks passed.".
- `none`: the task goes to `pr_ready` when no check showed up for `prChecksNoCheckMinutes`. The note tells that the PR has no CI checks. Before the wait, the workflow reads the checks once (activity `hasNoPrChecks`): a PR with no check goes to `pr_ready` at once. A failed first read sends no result: the task waits in `pr_checks`.
- No `passed` or `failed` result for `prChecksTimeoutMinutes`: the task goes to `pr_ready`. The note names the pending checks.
- `failed` with `auto` and fewer than `maxCiRounds` CI rounds: a CI round starts at once.
- `failed` with `button`, or at `maxCiRounds`: the task goes to `pr_ready` with a note that names the failed checks and with the failed-check mark. **Fix checks** (dashboard, `POST /api/tasks/:id/fix-checks`) starts one CI round, also at the limit. It works only for a task in `pr_ready` with the mark.
- A "Request changes" review, a merge, and a close act as in `pr_ready`. A reopen goes to `pr_checks` again.
- The mark clears when a CI round, a PR round, or a conflict round starts, and when the task leaves `pr_ready`.

A CI round is a PR round with no review. It runs the route `code`: the code agent gets `/work/in/ci-failures.md` and no review threads, then review, QA, check, and push. If the failure text is empty or its read fails, no round starts: the task goes to `pr_ready` with the mark. For the final PR of an epic, a CI round is a fix story with the failure text.

### CI failures in a PR round

With `prChecks` not `off`, the start of a PR round reads the CI result of the head commit of each PR of the task (the lead PR and the PRs of the `with` repositories).

- The factory counts a check run with the conclusion `failure`, `timed_out`, or `startup_failure`, and a commit status with the state `failure` or `error`. It does not count the checks in `prChecksIgnore` and the check runs of its own GitHub App.
- For each failed check, the text has the name, the details URL, the title, the summary, the annotations (`path:line [level] message`), and, for a GitHub Actions job, the last lines of the log of the first failed step. The factory cuts each part and the full text to the sizes of `ciFailureContext` in `factory.yaml`, and writes a mark at each cut.
- The factory saves the text with the PR round. The triage step and the code step get it as `/work/in/ci-failures.md`. The agent must fix the cause and must not turn off a check.
- A round with failed checks never has the route `reply`: the route becomes `code`.
- A read error of GitHub gives a warning in the log. The round still starts, with no CI text.
- The factory reads this text when a "Request changes" round or a CI round starts.
- In an epic, the fix story of a "Request changes" round has the remarks of the review and this text.
- A task that started before `prChecks` existed has `prChecks: off`. Its review round gets no CI text: write the failed checks in the review.

### Triage of the PR review

| Kind | Meaning | What happens |
|---|---|---|
| `code` | A small change in the code. | The code step changes it. |
| `test` | Add or change a test. | The code step adds it. QA writes a blocking finding while the test is missing. |
| `spec` | The approach is wrong. | The round gets a new spec version before the code. |
| `no_change` | A question or a remark. | Only an answer in the thread. |

- One `spec` remark or more gives the route `spec`. Only `no_change` remarks give the route `reply`. Other rounds use the route `code`.
- The reviewer can set the route with a line in the text of the review: `factory: spec` or `factory: code`. With `factory: spec`, the triage does not run.
- A remark that the triage did not classify gets `code`.
- A remark that asks to resolve a merge conflict is never `spec`. If `pr-review.json` has `sync`, the triage uses it: `conflict` gives `code`, and `merged` or `no_new_commits` gives `no_change` with a reply that the branch merges with no conflict. With no `sync`, the triage runs `git merge-tree` itself.
- The format of `sync` in `pr-review.json`. `files` lists the conflict files of the repository:

  ```json
  {"result": "conflict", "note": "conflict with main in a.ts.", "check": "none",
   "repos": [{"repo": "o/r", "baseBranch": "main", "files": ["a.ts"]}]}
  ```

  `result` is `merged`, `no_new_commits`, or `conflict`. `check` is `passed`, `failed`, or `none`.
- The task page and the comment of the round on the PR show the kinds and the route.

### Epics

An epic starts from the split run of a task with the label `factory` (`epic.autoSplit`). With `epic.autoSplit: false`, the repository has no epics. The step `plan` writes a plan of stories. `epic.planApproval` sets who approves the plan: `specApproval` does not apply to it. Then each story is a task on the epic branch `factory/epic-<issue>`, and one PR merges the epic branch into the target branch of the epic. See [Epics](DECISIONS.md#epics) in DECISIONS.md.

| Key | Values | Default | Meaning |
|---|---|---|---|
| `epic.maxParallelStories` | An integer from 1 to 10 | `3` | The maximum number of stories that run at the same time. Two stories with a common area never run at the same time. |
| `epic.planApproval` | `manual`, `auto`, `questions` | `questions` | The approval of the plan of an epic, as `specApproval` for a spec. `manual`: a person approves each plan version. `auto`: the factory approves with no review. `questions`: the factory approves a plan with no open questions; a plan with open questions waits for an answer or for `questionTimeoutMinutes`. It applies also to a plan after **Replan**. A task that started before this setting has `manual`. The split run with one story has no plan approval. |
| `epic.storySpecApproval` | `manual`, `auto`, `questions` | `auto` | The spec approval of each story. It replaces `specApproval` for the stories. |
| `epic.maxConflictRounds` | An integer from 0 to 5 | `2` | The code runs that merge the epic branch into a story branch: a conflict of the sync before the merge and a conflict at the merge. The count is for the whole story. After the last one, the story fails. **Retry** gives one more round. A round with no new commit has no review and QA: the factory tries the merge again at once. |
| `epic.storyPr` | `on_problem`, `always` | `on_problem` | `on_problem`: a story has no PR. The factory merges the story branch into the epic branch with one squash commit and does not push the story branch. Only a story with open blocking findings gets a PR to the epic branch and waits for a person. `always`: each story has a PR, and the factory merges it. |
| `epic.autoSplit` | `true`, `false` | `true` | `true`: a task with the label `factory` first runs the step `plan`. One story: the task continues as usual, and the plan is not saved. More stories: the task becomes an epic, and its plan goes to the review. |
| `epic.commitStorySpecs` | `true`, `false` | `false` | `false`: only the plan of the epic goes to the repository. The spec of a story stays in the factory database and on the task page, and the agents get it as `in/spec.md`. `true`: the factory also commits the spec of each story to its story branch. `commitSpec: false` turns off all spec commits, also with `true` here. A task that started before this setting has `true`. |

- With the default settings, the only spec file that an epic puts in the repository is its plan. See `epic.commitStorySpecs`. With `commitSpec: false`, an epic puts no spec file and no plan file in the repository: the epic branch starts at the tip of the default branch.
- The factory merges a story into the epic branch when the check passes and the review and the QA have no blocking finding.
- After the merge of the final PR, the factory deletes the epic branch and each story branch that it pushed.
- Before each new group of stories, the factory merges the target branch into the epic branch. A conflict stops the epic until a person decides.
- An epic needs `github.write: true` with a real agent: the stories start from the epic branch on GitHub.

### specPath

The factory replaces these placeholders:

- `{issue}`: the issue number of a GitHub task, or the issue key of a Jira task, for example `PROJ-123`.
- `{slug}`: the issue title in lowercase ASCII letters with dashes. The factory cuts the slug at a full word, at 40 characters or less.

The path must obey these rules:

- It is relative. It does not start with `/` and does not contain `..`.
- Its first folder is not `.ai-factory` or `.github`. The factory rejects all of `.github/`, not only `.github/workflows/`.

The protected folders are `.ai-factory/` and `.github/workflows/`. The agents must not change a file in them: a change gives a blocking finding of the factory.

### check

| Key | Values | Default | Meaning |
|---|---|---|---|
| `check.run` | A script path in `.ai-factory/`, or one shell command | — | Necessary if `check` is set. |
| `check.maxMinutes` | A number above 0, 240 or less | `40` | The time limit of the check. The old key `maxSeconds` (seconds) also works in `.ai-factory/pipeline.yaml`. Set only one of the two. |

If `run` is a path such as `.ai-factory/check.sh`, the script must exist on the default branch. Other values run as one shell command with `set -e`.

The factory runs a script as an executable file. Its `#!` line selects the interpreter, for example `#!/usr/bin/env bash`. A script with no `#!` line runs with `sh` (dash in the Debian images). The same rule applies to the prepare script.

The check runs in `/work/repo` after each successful code run:

- Exit code 0 means that the check passed. Other exit codes give a blocking finding with the last 200 lines of the output.
- The variables `FACTORY_BASE_SHA`, `FACTORY_BRANCH`, `FACTORY_ROUND`, `FACTORY_STEP`, and `FACTORY_WITH` are set. `FACTORY_WITH` is the list of the `path` values of the `with` checkouts of the run, separated by a space, or an empty string. `FACTORY_STEP` is `code` after a code run and `sync` in the check-only run of the [sync with the base branch](#sync-with-the-base-branch).
- The script can write `/work/out/check.json` with findings in the format of the review findings.
- The factory runs its own copy of the script from the default branch. A change of the script in the task branch has no effect.

#### Evidence

The code step and the QA step can write `/work/out/evidence.md`: Markdown with the proof of their checks, for example a table of requests before and after the change. The file is optional. To require it, make the check fail when the file is missing.

- The factory hides the secret values, as in the log, and cuts a long text.
- The PR body has the section "Evidence": the evidence of the last successful code run, and the evidence of the successful QA run of the same round.
- The final PR of an epic has one part of "Evidence" for each merged story that has evidence.
- The task page shows the evidence of the selected run above its log.

**Screenshots.** The same steps can write PNG, JPEG, or WebP images to `/work/out/screenshots/` and refer to them in the evidence, for example `![Employee card](screenshots/employee-card.png)`. The factory keeps only the referenced images, uploads them when it writes the PR, and puts their addresses in the PR text. The agent gets no GitHub access, and the task branch gets no images. An image that is not available gets the mark `[Screenshot not available: <name>: <reason>]`. A problem with a screenshot does not stop the task. The limits are in the key `screenshots` of `factory.yaml`.

### prepare

| Key | Values | Default | Meaning |
|---|---|---|---|
| `prepare.run` | A script path in `.ai-factory/`, or one shell command | — | Necessary if `prepare` is set. |
| `prepare.maxMinutes` | A number above 0, 60 or less | `15` | The time limit of the preparation. The old key `maxSeconds` also works, as for `check`. |

The preparation makes the workspace the same in each run that it is for, so the agent does not install the tools and the dependencies itself.

It runs in `/work/repo` in each run of the steps spec, code, review, and QA, in the [baseline check](#baseline-check), and in the check-only run of the [sync with the base branch](#sync-with-the-base-branch), after the repositories are ready and before the agent starts:

- The variables `FACTORY_BASE_SHA`, `FACTORY_BRANCH`, `FACTORY_ROUND`, `FACTORY_STEP`, and `FACTORY_WITH` are set. `FACTORY_WITH` is the list of the `path` values of the `with` checkouts of the run, separated by a space, or an empty string. `FACTORY_STEP` is `spec`, `code`, `review`, `qa`, `baseline`, or `sync` (the check-only run of the [sync with the base branch](#sync-with-the-base-branch)). The script gets no GitHub token and no model token. It gets the project secrets of the step (see [secrets](#secrets)).
- The `plan` and `triage` steps have no preparation: they only read, and do not run the project. Thus their agents have no installed dependencies.
- The file `/work/in/with.tsv` lists the checkouts of the `with` repositories, if the task has them.
- Exit code 0 means that the preparation is done. Another exit code, or the time limit, stops the run: the run fails, and the agent does not start. **Retry** starts the step again.
- The preparation must not change a file that Git tracks, for example a lock file. Then the run fails with the list of the files. Use the frozen mode of the package manager, for example `npm ci` or `uv sync --frozen`.
- The new files that Git does not ignore, for example `node_modules/`, go to `.git/info/exclude`. The commits of the agent do not take them.
- The time of the preparation is a part of the time limit of the step.
- The factory runs its own copy of the script from the default branch, as for the check.

### steps

The keys of `steps` are `spec`, `code`, `review`, `qa`, `triage`, and `plan`. `plan` runs for an epic. With `epic.autoSplit: true` (the default), `plan` also runs first for each task with the label `factory` as a split check: one story keeps it a task, more stories make it an epic. See [Epics](#epics). Each step can set these keys:

| Key | Values | Default | Meaning |
|---|---|---|---|
| `agent` | `simulated` or the name of an agent in `factory.yaml` (built in: `claude-code`, `copilot-cli`, `opencode`) | The agent of the repository in `factory.yaml` | The agent of the step. A project file can name only the agent of its repository and the agents of the `pipeline` layers of `factory.yaml`. See [Pipeline layers](#pipeline-layers). |
| `model` | `x-strong`, `strong`, `base`, `light` | `strong` for `spec` and `plan`, `light` for `triage`, `base` for the other steps | The model level of the step. See [Model levels](#model-levels). |
| `maxMinutes` | A number above 0, 1440 or less | 30 for `spec`, `review`, `qa`, and `plan`. 60 for `code`. 10 for `triage`. | The time limit of one run. |
| `maxCostUsd` | A number above 0, 1000 or less | 2 for `spec`, `review`, and `qa`. 5 for `code`. 0.5 for `triage`. 3 for `plan`. | The cost limit of one run, in US dollars. |
| `instructions` | Text | The role text of the factory | Replaces the role text of the factory prompt. |
| `extraInstructions` | Text | No text | Adds text after the role text. |
| `secrets` | A list of secret names from `factory.yaml` | No secrets | The project secrets of the step. Not permitted for `spec`, `triage`, and `plan`. |
| `mcp` | A list of MCP server names | All servers of the repository | Makes the list smaller. `[]` gives no server. See [mcp](#mcp). |

The role texts of the factory are in `apps/factory/prompts/role/`. `instructions` and `extraInstructions` are plain text, not templates. See [PROMPTS.md](PROMPTS.md).

### Model levels

A step names a model level, not a model. `models` of each agent in `claude`, `copilot`, and `opencode` in `factory.yaml` give the model of each level for each agent. When the factory changes the agent, the pipeline files do not change.

| Level | Use | Default model of `claude-code` | Default model of `copilot-cli` | Default model of `opencode` |
|---|---|---|---|---|
| `x-strong` | The most difficult work | `fable` | `claude-opus-5.5` | `anthropic/claude-fable-5-2` |
| `strong` | Plans and specs | `opus` | `claude-opus-5.5` | `anthropic/claude-opus-5-5` |
| `base` | Code, review, and QA | `sonnet` | `claude-sonnet-5.5` | `anthropic/claude-sonnet-5-5` |
| `light` | Small and simple work | `haiku` | `claude-haiku-5.5` | `anthropic/claude-haiku-5-5` |

For Claude Code, an alias such as `opus` gives the latest model of the family. A full model name, for example `claude-opus-5-5`, keeps one model.
Copilot CLI has no aliases and no Fable model. Use a Copilot model ID, for example `claude-sonnet-5.5` or `gpt-6.1-sol`.
OpenCode needs a `provider/model` ID, for example `openai/gpt-6.1-sol`. The provider of the model selects the key variable.

For Copilot CLI, `maxCostUsd` becomes a limit in AI credits (1 AI credit is 0.01 USD). The minimum of Copilot CLI is 30 AI credits, so a limit below 0.30 USD becomes 0.30 USD.

OpenCode has no cost limit. The factory sums the cost after each model call and stops the run when the sum goes above `maxCostUsd`. The limit is soft: one model call can go above it. When OpenCode does not know the price of a model, the cost is 0.

The run list on the task page shows the model and the level of each run. At the start of the run, it shows the name from `factory.yaml`. After the run, it shows the full model ID that the agent reported.

### mcp

The owner of the factory defines MCP servers in `mcpServers` and grants them to a repository in `repositories[].mcp` (both in `factory.yaml`). A step gets all servers of its repository. `steps.<step>.mcp` makes the list smaller:

- It is permitted only in `pipeline` of a repository in `factory.yaml` (layer 3) and in `.ai-factory/pipeline.yaml` (layer 4). In `pipeline` of `factory.yaml` and in `factory.defaults.yaml` it makes `factory.yaml` not correct.
- A name must be a server of the repository.
- A list replaces the list of a lower layer. `mcp: []` gives the step no server.
- The factory resolves the list at the start of each step run. A server that the repository does not grant any more is skipped with a warning.

### secrets

A step gets a project secret only if two conditions are true:

1. The environment template of the repository in `factory.yaml` grants the secret: `environments.<name>.files` or `environments.<name>.env`.
2. The step lists the secret name in `steps.<step>.secrets`.

The factory does these things in each run of the step:

- It reads the value at the start of the run. A new secret file works with no restart of the factory.
- It puts each secret file at its path in the container, with the permissions 600 and the owner `agent`.
- It gives the secret variables to the prepare script and to the agent. The repository setup, the finish script, and the check do not get them.
- It removes the secret files after the agent. The check of the factory does not get them.
- It hides the values in the run log. For a file, it hides the value of each `key = value` line.
- The prompt tells the agent the paths and the variable names, never the values.

A secret name that the environment does not grant makes the file not correct. The "Repositories" page shows the error.
A secret file that the factory cannot read, or a variable that is not set, fails the run. **Retry** starts it again after the fix.

## Settings that you cannot change

- The set of steps and their order. You cannot add or remove a step. The `review` step and the `qa` step always run at the same time.
- The contract part of the prompt: the files, the result format, and the rules. `instructions` replaces only the role text.
- The source of the check script and of the prepare script. The factory always uses the copy from the default branch.
- The limits in `pipelineLimits`. See [Limits of factory.yaml](#limits-of-factoryyaml).
- The settings of `factory.yaml` outside `pipeline`, for example the container image, the runners, `github.write`, and the secrets that a template grants. A step can only ask for fewer secrets.

## Example

```yaml
version: 1
specApproval: manual            # manual: a person approves each spec. auto: no review.
specPath: docs/specs/{issue}-{slug}.md
commitSpec: true                # false: no spec and no plan file in the repository
baselineCheck: true             # false: no check of the base commit
withSelection: all              # spec: the spec agent selects the with repositories
history: full                   # shallow: the runs get only the recent commits that the task needs
maxFixRounds: 3                 # code runs after blocking findings
maxSpecChanges: 3
maxPrRounds: 3                  # rounds after a "Request changes" review of the PR
maxConflictRounds: 2            # code runs that resolve a conflict with the base branch before a push
prConflict: button              # button: a person starts the conflict round of a waiting PR. auto: the factory.
prClosedDays: 14                # a closed PR waits this number of days for a reopen
prChecks: auto                  # off: no wait. button: wait, then **Fix checks**. auto: wait, then a CI round
maxCiRounds: 2                  # CI rounds after a failed check
prChecksIgnore: []              # names of checks and statuses to ignore
prChecksTimeoutMinutes: 60      # the wait for the end of the checks of a PR
prChecksNoCheckMinutes: 5       # the wait for the first check
check:
  run: .ai-factory/check.sh     # a script in .ai-factory/, or one shell command
  maxMinutes: 40
prepare:
  run: .ai-factory/prepare.sh   # before each run, but not before triage: tools and dependencies
  maxMinutes: 15
steps:
  code:
    maxMinutes: 60
    maxCostUsd: 5
    extraInstructions: |
      Run cargo clippy before each commit.
    secrets: [akamai-edgerc]    # factory.yaml must grant it to the environment of the repository
  review:
    maxCostUsd: 3               # the other keys of review keep the default values
  triage:
    model: base                 # the classification of the PR review remarks. Default: light
```
