# From issue to merge

This page shows the full path of a task in one view. The top row has the start and the end of a task: the issue and the pull request. The bottom row has the checkpoints where a person decides during the work. An epic uses the same path for each story.

<ArchDiagram name="task-lifecycle" alt="Top row: issue and pull request. Middle row: plan, spec, code, review and QA. Bottom row: approve plan, approve spec, spec is wrong." />

## The path

1. **Plan.** A task with the label `factory` first runs the step `plan` (`epic.autoSplit: true`). One story: the task continues to the spec. More stories: the task becomes an epic, and a person approves the plan.
2. **Stories.** After the approval, the factory starts up to `epic.maxParallelStories` stories at the same time. Each story goes through the same spec, code, review, and QA as a task.
3. **Spec.** The spec agent writes the spec and the open questions. `specApproval` tells if a person must review the spec. A story uses `epic.storySpecApproval` (default `auto`).
4. **Code and checks.** The code agent commits and runs the check script. Review and QA run at the same time. A blocking finding starts a fix round.
5. **Pull request.** A task opens its own PR. A story of an epic opens no PR: when its checks pass, the factory merges it into the epic branch `factory/epic-<issue>`. When all stories are done, one final PR merges the epic branch into the default branch. A person merges the PR, or selects "Request changes" for a [PR round](./pr-round).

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
| <span class="hitl">Approve plan</span> | The plan has more than one story | Approves the plan. `specApproval` does not apply to a plan. |
| <span class="hitl">Approve spec</span> | `specApproval: manual`, or `questions` with open questions | Approves, answers the questions, or writes comments. |
| <span class="hitl">Spec is wrong</span> | The code agent reports a blocking problem in the spec | Changes the spec, or continues with an instruction. |
| <span class="hitl">Pull request</span> | The PR or the final epic PR is ready | Merges, or selects "Request changes" for a [PR round](./pr-round). |
| <span class="hitl">Retry or Cancel</span> | The task is in `failed` or `stopped` | Starts the step again from the last checkpoint, or ends the task. |

## What runs with no person

- The plan of a task with one story.
- The spec with `specApproval: auto`. This is the default for the stories of an epic.
- The code step, the check script, review, and QA.
- Fix rounds after a blocking finding, up to `maxFixRounds`. At the limit, the factory opens a draft PR.
- The merge of each story into the epic branch when its checks pass.
- The merge of `origin/<base>` into the task branch before each push.
