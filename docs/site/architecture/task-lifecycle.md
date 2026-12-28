# From issue to merge

This page shows the full path of a task in one view. The factory runs all the steps: it starts each agent, runs the checks, and moves the task to the next step. The agents do the steps in the second row. The blue boxes are the points where the task stops and a person decides. An epic uses the same path for each story.

<ArchDiagram name="task-lifecycle" alt="An issue starts the plan, then the spec, the code, and review and QA. A person approves the plan of an epic and the spec, and decides when the spec is wrong. After the CI checks, a person merges the pull request." />

## The path

1. **Plan.** A task with the label `factory` first runs the step `plan` (`epic.autoSplit: true`). One story: the task continues to the spec. More stories: the task becomes an epic, and `epic.planApproval` tells if a person must approve the plan. With `questions` (the default), a plan with no open questions needs no person.
2. **Stories.** After the approval, the factory starts up to `epic.maxParallelStories` stories at the same time. Each story goes through the same spec, code, review, and QA as a task.
3. **Spec.** The spec agent writes the spec and the open questions. `specApproval` tells if a person must review the spec. A story uses `epic.storySpecApproval` (default `auto`).
4. **Code and checks.** The factory runs the check script on the base commit (`baselineCheck: true`, the default) at the same time as the first spec run, and reads the result before the first code run. If this check fails or cannot run, the task stops in `failed` before the code agent starts. The code agent commits and runs the check script. Review and QA run at the same time. A blocking finding starts a fix round.
5. **CI checks.** After the push, the task waits for the CI checks of the PR (`prChecks`). With `auto` (the default), a failed check starts a CI round: the code agent gets the CI errors. `maxCiRounds` limits these rounds. With `button`, a person clicks **Fix checks**. A PR with no checks is ready at once. A story PR does not wait for the CI checks.
6. **Pull request.** A task opens its own PR. A story of an epic goes into the epic branch `factory/epic-<issue>`. With `epic.storyPr: on_problem` (the default), a story opens no PR: when its checks pass, the factory merges it into the epic branch. Only a story with open blocking findings after `maxFixRounds` gets a PR to the epic branch and waits for a person. With `epic.storyPr: always`, each story gets a PR to the epic branch, and the factory merges it. When all stories are done, one final PR merges the epic branch into the default branch. It has the evidence of the stories, with their screenshots. A person merges the PR, or selects "Request changes" for a [PR round](./pr-round).

## Spec approval

| `specApproval` | A person reviews the spec |
|---|---|
| `auto` | Never. |
| `questions` | Only when the spec has open questions. With no answer in `questionTimeoutMinutes`, the factory takes the recommended options. |
| `manual` | Always. This is the default. |

The spec agent writes the open questions to `questions.json`. Each question has 2 to 5 options and one recommended option. The spec text follows the recommended options. A comment of a person gives a new spec version.

## Where a person decides

| Point | When | What the person does |
|---|---|---|
| <span class="hitl">Approve plan</span> | `epic.planApproval: manual`, or `questions` with open questions | Approves the plan or answers the questions. `specApproval` does not apply to a plan. |
| <span class="hitl">Approve spec</span> | `specApproval: manual`, or `questions` with open questions | Approves, answers the questions, or writes comments. |
| <span class="hitl">Spec is wrong</span> | The code agent reports a blocking problem in the spec | Changes the spec, or continues with an instruction. |
| <span class="hitl">Pull request</span> | The PR or the final epic PR is ready | Merges, or selects "Request changes" for a [PR round](./pr-round). |
| <span class="hitl">Fix checks</span> | The PR in `pr_ready` has failed CI checks: `prChecks: button`, or the limit `maxCiRounds` | Clicks **Fix checks** on the task page. The factory starts one CI round. |
| <span class="hitl">Resolve conflicts</span> | The PR in `pr_ready` has a conflict with its base branch, and `prConflict: button` (the default) | Clicks **Resolve conflicts** on the task page. The factory starts a conflict round. |
| <span class="hitl">Epic is blocked</span> | The epic is in `epic_blocked`: a story ended with no merge, or the sync of the epic branch with the default branch has a conflict or a failed check | **Restart** a story from the epic branch, or **Skip** it. **Retry sync** after a fix of the epic branch by hand, or **Resolve by agent** (a sync story merges the default branch). **Replan** with a reason: the splitter writes a new plan version for approval. |
| <span class="hitl">Retry or Cancel</span> | The task is in `failed` or `stopped` | Starts the step again from the last checkpoint, or ends the task. |

## What runs with no person

- The plan of a task with one story, and the plan of an epic with no open questions (`epic.planApproval: questions`).
- The baseline check of the base commit, beside the first spec run.
- The spec with `specApproval: auto`. This is the default for the stories of an epic.
- The code step, the check script, review, and QA.
- Fix rounds after a blocking finding, up to `maxFixRounds`. At the limit, the factory opens a draft PR.
- CI rounds after a failed CI check with `prChecks: auto`, up to `maxCiRounds`.
- The merge of each story into the epic branch when its checks pass. With `epic.storyPr: on_problem`, a story with no open blocking findings gets no PR.
- The merge of `origin/<base>` into the task branch before each push.
