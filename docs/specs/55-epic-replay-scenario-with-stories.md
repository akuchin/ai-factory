## Summary

**Problem**
- The replay test, which finds a workflow change that breaks running tasks, has only one simple task history. A change of the epic code (an epic is a large task that the factory splits into stories) can still break a running epic after a deploy, and no test finds it.

**Idea**
- We run one full epic on a local test server with fake steps: the plan splits the task into two stories, a person approves the plan, the two stories run and merge, the last update of the epic branch from the main branch has a conflict, a person selects "Retry sync", and the final pull request merges.
- We save the history of the epic and the history of each story to files. The existing replay test then replays them on each test run. The epic history goes through the newest epic code path (the final sync), so a change of this path that breaks old epics fails the test.

**What the agent will do**
1. Add fake epic steps (plan, start of the epic, sync, story merge, final PR) in `apps/factory/test/replay/epic-harness.ts`, so that an epic can run with no GitHub and no agent.
2. Change the record harness `apps/factory/test/replay/harness.ts` and the record command `apps/factory/scripts/record-histories.ts`, so that one scenario can also save the histories of its story workflows.
3. Add the scenario `apps/factory/test/replay/scenarios/epic-final-sync.ts` with the run above.
4. Add a check to `apps/factory/test/replay.test.ts` that one saved history goes through the final sync path.
5. Record and commit the epic history and the two story histories, and add one paragraph to `docs/ARCHITECTURE.md`.

**Result**
- Before: a change of the epic code that breaks running epics passes all tests. After: the normal test command replays a full epic and its stories and fails on such a change.

**No change**
- The workflow code, the activities, the existing workflow tests, the task happy-path scenario, and its history file do not change.

**Risks and assumptions**
- The epic starts as a normal task that the plan splits, because since the removal of the epic label this is the only way that the factory starts an epic. No history of a directly started epic workflow is recorded.
- The person's decision in the scenario is "Retry sync", not "Skip", because it goes through the conflict branch of the final sync.
- The story histories have their own files, named after the scenario and the story key.
- The sibling story (the other task scenarios) also edits the record harness. The changes are small, but a merge conflict is possible.

## Goal

`apps/factory/test/histories/` has a recorded history of an epic that goes through the `epic-final-sync` patch, and the histories of its story workflows. `replay.test.ts` replays all of them and passes.

## Current behavior

- `test/replay/harness.ts` (`recordScenario`) runs one workflow on `TestWorkflowEnvironment.createTimeSkipping()` and returns only the history of this workflow.
- `fakeTaskActivities()` has no epic activities (`makeEpic`, `startEpic`, `syncEpic`, `mergeStory`, `mergeStoryBranch`, `openEpicPr`, `cleanupEpic`, `skipStory`, `createFixStory`, `createSyncStory`). It sets `epic.autoSplit: false`. Its `runAgentStep` returns no `planStories`, and it has one spec version counter for all tasks.
- `scripts/record-histories.ts` writes one file `<scenario>.<commit>.json` for each scenario.
- `test/histories/` has only `task-happy-path.35455c0.json`. No history goes through `epic-final-sync`.
- In production, an epic starts only as `taskWorkflow` with `epic.autoSplit: true` (#52). The split check gives more than one story, `makeEpic` runs, and `runEpic()` runs in the same workflow. Each story is a child `taskWorkflow` with `{ taskId, story: true }` and the workflow ID `storyWorkflowId(parentId, key)` (`src/temporal/epic.ts`).
- `epic-final-sync` (`workflows.ts` near lines 864 and 921): when all stories are done and a story merged after the last sync, the epic calls `syncEpic` before the final PR. A conflict sets `epic_blocked`. `retry_sync` syncs again.

## Required behavior

- `pnpm --filter factory record-histories epic-final-sync` writes three files: the epic history and one history for each of the two stories.
- `pnpm --filter factory record-histories` with no names records all scenarios, as before.
- `replay.test.ts` replays the new files with the other files and passes on the current code.

## Requirements

- R1. `apps/factory/test/replay/epic-harness.ts` exports `fakeEpicActivities(opts)`. It returns a `Scenario['activities']` function that has all activities of `fakeTaskActivities()` and the epic activities in "Current behavior". The pipeline has `epic.autoSplit: true` and `specApproval: 'manual'`.
- R2. The fake `runAgentStep` of R1 returns `planStories` and `specVersion` for the `plan` role, and keeps one spec version counter for each `taskId`. The plan has two stories: `a`, and `b` that depends on `a`.
- R3. The fake `startEpic` gives each story a new `taskId` and the workflow ID `storyWorkflowId(<epic workflow ID>, key)`. It reads the epic workflow ID from the activity context (`Context.current().info.workflowExecution.workflowId`).
- R4. The fake `recordState` of R1 adds to the scenario `states` only the states of the epic task. The states of the stories go to a separate list, so that `waitState` counts only epic states.
- R5. The fake `syncEpic` returns a conflict on the call that comes after the merge of the last story (the final sync), one time. All other calls return no conflict.
- R6. `Scenario` gets an optional field `children: string[]` with the story keys whose histories the harness saves. After the workflow result, `recordScenario()` fetches the history of each child with `env.client.workflow.getHandle(storyWorkflowId(workflowId, key)).fetchHistory()`.
- R7. `recordScenario()` returns a list of `{ name, history }`. The first item is the main workflow with `name` = the scenario name. Each child item has `name` = `<scenario>--<key>`. `record-histories.ts` writes each item to `test/histories/<name>.<commit>.json` and prints each path. A scenario with no `children` gives one file with the same name as before.
- R8. `test/replay/scenarios/epic-final-sync.ts` starts `taskWorkflow` with `{ taskId: 1 }`, `fakeEpicActivities()`, and `children: ['a', 'b']`. The drive: wait for `spec_review`, send `approveSpec` with version 1, wait for `epic_blocked`, send `epicAction` `{ action: 'retry_sync' }`, wait for `pr_ready`, send `prEvent` `{ kind: 'merged' }`.
- R9. The `verify` of R8 fails when one of these is false: the epic states contain `spec_review`, `stories_running`, `epic_blocked`, and `pr_ready` in this order; the last state is `merged`; the result has `merged: true`; `syncEpic` ran three times; both stories merged, `a` before `b`; `cleanupEpic` ran one time.
- R10. `replay.test.ts` has a test that one or more files in `test/histories/` have a marker event of the patch `epic-final-sync`. Temporal records `patched()` as a `markerRecordedEventAttributes` event with the patch ID in its details payload. The test decodes the payloads, and does not compare the raw base64 text.
- R11. The three recorded files are in `test/histories/`. `replay.test.ts` passes, and the existing file stays.
- R12. `docs/ARCHITECTURE.md`, section of the replay test, tells that a scenario with child workflows also writes `<scenario>--<key>.<commit>.json` for each child, and that the epic scenario starts as a task that the plan splits.

## Design

```mermaid
sequenceDiagram
  participant D as Drive
  participant E as Epic (taskWorkflow, taskId 1)
  participant A as Story a (child)
  participant B as Story b (child)
  E->>E: split plan, 2 stories, makeEpic
  E-->>D: spec_review
  D->>E: approveSpec v1
  E->>E: startEpic
  E->>A: startChild
  A-->>E: merged
  E->>E: syncEpic (no conflict)
  E->>B: startChild
  B-->>E: merged
  E->>E: final syncEpic: conflict, epic_blocked
  D->>E: epicAction retry_sync
  E->>E: final syncEpic (no conflict)
  E->>E: openEpicPr, pr_ready
  D->>E: prEvent merged
  E->>E: cleanupEpic, merged
```

- `epic-harness.ts` imports `fakeTaskActivities` and spreads its result, then adds or replaces the epic activities. Use the fakes of `test/epic-workflow.test.ts` as the example. The counters (`syncEpic` calls, merges in order, `cleanupEpic` calls) stay in the closure. The `verify` reads them through an object that `fakeEpicActivities` also returns, or through a factory that the scenario file calls; select the simpler one.
- Stories use `storySpecApproval: auto` and `storyPr: on_problem` from the defaults, so the story runs need no signals: spec, code, review, then `mergeStoryBranch`. The fakes of `mergeStory` and `mergeStoryBranch` both return `{ merged: true }`.
- The children run on the task queue of the epic, so the worker of the harness runs them. `ParentClosePolicy.ABANDON` has no effect, because all children end before the epic.
- `Worker.runReplayHistories()` reads the workflow type from the history, so `replay.test.ts` needs no change for the child files. A story history replays alone: the replay does not need the parent.
- Keep the harness change small. The sibling story `replay-task-scenarios` adds files in `scenarios/` and can also touch `harness.ts`.

## Tests

- `pnpm --filter factory record-histories epic-final-sync` passes (the `verify` of R9 runs in it) and writes three files.
- `pnpm --filter factory record-histories task-happy-path` writes one file with the old name pattern.
- `pnpm --filter factory test` passes, with the replay of the four files and the patch marker test of R10.
- Check by hand one time: remove the `patched(EPIC_FINAL_SYNC_PATCH)` condition at the final sync, run the replay test, and see that the epic history fails. Revert the change. Write the result in the PR.

## Out of scope

- The other task scenarios (failure and retry, spec problem, PR triage, translation, cancel): story `replay-task-scenarios`.
- A history of `epicWorkflow` that starts directly, the `skip`, `restart`, `resolve_sync`, and `replan` actions, and the PR rounds of the final PR.
- Changes of `workflows.ts`, the activities, and `test/epic-workflow.test.ts`.
