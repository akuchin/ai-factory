## Summary

**Problem**
- In an epic, the factory commits the spec of each story to the repository. Nobody read or approved most of these files, and they fill the final PR of a large epic.

**Idea**
- The person approves only the plan of the epic, so only the plan goes to the repository. The spec of a story stays in the factory database and on the task page. The agents already get the spec from the database, not from the repository, so they work as before.
- A new epic setting turns the old behaviour back on. Tasks that started before the change keep the old behaviour.

**What the agent will do**
1. Add the setting "commit story specs" (default: off) to the pipeline schema in `apps/factory/src/pipeline/schema.ts`, to the shared epic settings in `packages/shared/src/pipeline.ts`, and to `apps/factory/factory.defaults.yaml`.
2. Change the spec approval step in `apps/factory/src/temporal/task.ts` so that, for a story with the setting off, it only creates the story branch and records the approval, with no file commit.
3. Change the PR text in `apps/factory/src/temporal/pull-request.ts` and `apps/factory/src/github/pr.ts`, so that a story PR links to the spec on the task page, not to a missing file.
4. Document the setting and the decision in `docs/PIPELINE.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md`, and add tests.

**Result**
- Final PR of an epic: one spec file for each story plus the plan → only the plan.
- Usual tasks and the plan of an epic: no change.

**No change**
- The text that the code, review, and QA agents get, the spec review page, the spec approval rules of the stories, and the commit of the plan.

**Risks and assumptions**
- Assumption: a story PR shows the spec version with a link to the task page. No question was asked about this.
- Risk: a story branch has no commit before its first code run. A code run with no change gives a story with no commit, as for a usual task with no change.
- This adds a decision to "Epics" in `docs/DECISIONS.md`. It changes no earlier decision.

## Goal

With the default settings, the factory commits only the plan of an epic to the repository. The specs of the stories stay in the factory. A setting gives the old behaviour.

## Current behavior

- `startEpic()` in `apps/factory/src/temporal/epic.ts` commits the plan to the epic branch as `docs/specs/{issue}-epic-{slug}.md`.
- After the approval of a story spec, `commitSpec()` in `apps/factory/src/temporal/task.ts` calls `mirror.commitFile()`. This creates the story branch from the epic branch if it does not exist, and commits `docs/specs/{issue}-{story slug}.md`. Then it calls `store.setTaskBranch(task.id, branch, sha)` and `store.setApprovedSpec(task.id, version, path, sha, by, user)`.
- The story branch goes into the epic branch with a squash commit (`mergeStory` in `epic.ts`) or a story PR. Thus the final PR has one spec file for each story.
- `getTaskExtra()` in `apps/factory/src/db/store.ts` returns `approvedSpec` only when the path and the SHA are not null.
- `approvedSpecLink()` in `apps/factory/src/temporal/pull-request.ts` makes the URL `https://github.com/{repo}/blob/{branch}/{path}`. `prBody()` in `apps/factory/src/github/pr.ts` writes "Approved spec: [`path`](url) (version N ...). History and comments: {task page}#spec".
- `container-agent.ts` gives the approved spec to each run as `in/spec.md` from the database.
- `resolvePipeline()` in `packages/shared/src/pipeline.ts` fills the missing epic fields of a saved pipeline from `LEGACY_PIPELINE.epic`, and overrides `autoSplit` to `false` for old tasks.

## Required behavior

- New pipeline setting `epic.commitStorySpecs`, `true` or `false`, default `false`.
- `false`: for a story, `commitSpec()` makes no commit. The story branch exists at the tip of the epic branch (or at its current tip, if it exists already). The approval is recorded with the spec path and the tip SHA. The task page and the runs work as now.
- `true`: the current behaviour.
- A task that is not a story (a usual task, the plan of an epic) always commits its spec.
- A saved pipeline with no `commitStorySpecs` value acts as `true`.
- A story PR (`epic.storyPr: always`) of a story with no spec file shows the spec version and the link to the task page, and no link to a file.

## Requirements

- R1. `Epic` in `apps/factory/src/pipeline/schema.ts` has `commitStorySpecs: z.boolean()`. `EpicSettings` in `packages/shared/src/pipeline.ts` has `commitStorySpecs: boolean`. A pipeline layer can set it (`Epic.partial()`), and a value that is not a boolean gives a validation error.
- R2. `apps/factory/factory.defaults.yaml` has `commitStorySpecs: false` under `pipeline.epic`, with a comment that tells the reason (the person approves the plan; the story specs stay on the task page).
- R3. `resolvePipeline()` gives `epic.commitStorySpecs: true` when the saved `epic` has no such value, and the saved value when it has one. `LEGACY_PIPELINE` does not change.
- R4. `commitSpec()` of a story (`task.kind === 'story'`) with `commitStorySpecs: false` and an agent that uses the repository does not call `mirror.commitFile()`. It calls `mirror.createBranch(repo, branchOf(task), originRef(baseBranch))`, then `store.setTaskBranch(task.id, branch, sha)` and `store.setApprovedSpec(task.id, version, path, sha, by, user)` with the SHA from `createBranch()`. It returns `{ path, sha }`.
- R5. In R4, when the story branch exists already in the mirror (for example after a spec change), the SHA is the current tip of the branch. The branch does not move.
- R6. `commitSpec()` of a story with `commitStorySpecs: true`, of a usual task, and of an epic plan commits the spec as now.
- R7. With the simulated agent, `commitSpec()` records the approval as now, in the two modes.
- R8. After R4, `getTaskExtra()` returns `approvedSpec` with the version, the path, and the SHA, so the task page shows the approved version.
- R9. For a story with `commitStorySpecs: false`, `approvedSpecLink()` returns `path: null` and `url: null`. `prBody()` then writes "Approved spec: version N (...). Text, history and comments: {task page}#spec", with no file name. For other tasks the PR text does not change.
- R10. The code, review, and QA runs of a story get the approved spec as `in/spec.md` in the two modes (no change in `container-agent.ts`).
- R11. An epic with the simulated runner and the default settings: the final epic branch has only the plan file in the spec folder.
- R12. `docs/PIPELINE.md` has `epic.commitStorySpecs` in the table of the epic settings, and "Epics" tells which spec files go to the repository. `docs/DECISIONS.md` has a new decision under "Epics", with the date 2026-11-20 and the reason. `docs/ALTERNATIVES.md` has the approaches that were not selected. `pnpm test` passes.

## Design

```mermaid
flowchart TD
    A["commitSpec(story or task)"] --> B{"agent uses repository?"}
    B -- no --> S["setApprovedSpec(SIMULATED_SHA)"]
    B -- yes --> C{"story and commitStorySpecs false?"}
    C -- yes --> D["createBranch(story branch, epic branch)"]
    C -- no --> E["commitFile(spec)"]
    D --> F["setTaskBranch + setApprovedSpec(tip)"]
    E --> F
```

- One pure function decides if a task commits its spec, for example `commitsSpec(task, pipeline)` in `apps/factory/src/temporal/deps.ts`: `task.kind !== 'story' || resolvePipeline(pipeline).epic.commitStorySpecs`. A task with no saved pipeline commits (current behaviour). `commitSpec()` and `approvedSpecLink()` use it.
- `commitSpec()`: compute `path` as now, because `setApprovedSpec()` and `getTaskExtra()` need a path that is not null. The path is a label only: no file exists at it.
- `resolvePipeline()`: add `commitStorySpecs: true` next to `autoSplit: false`, before `...p.epic`, with a short comment: a task from before the setting committed each story spec. This is in the replay path, so it must stay pure. The workflow does not read the value; only the activities read it.
- `PrBodyInput.spec.path` in `apps/factory/src/github/pr.ts` becomes `string | null`. `approvedSpecLink()` needs the task, so pass the task (or its kind and pipeline) in place of only `taskId`.
- `apps/factory/test/helpers/activities-env.ts` and the fixtures that build a full epic object must get the new field, because `Epic` is strict.
- Docs: in `docs/ALTERNATIVES.md`, add "Commit each story spec always" (the old behaviour: files that nobody approved, a large final PR) and "Commit the story specs to one folder of the epic" (still files that nobody approved; the plan already has the content).

## Tests

- `apps/factory/test/pull-request.test.ts`:
  - A story with `commitStorySpecs: false`: no new commit; the story branch tip is the epic branch tip; `approvedSpec` has the version, the path, and this SHA (R4, R8).
  - The same story, a second `commitSpec()` after a code commit on the story branch: the SHA is the branch tip, and the branch does not move (R5).
  - A story with `commitStorySpecs: true`, and a usual task: the spec file is in the branch, as now (R6).
  - A story with a saved pipeline with no `commitStorySpecs`: the spec is committed (R3).
  - The PR body of a story with no spec file has no file name and has the task page link (R9).
- `apps/factory/test/resolve-pipeline.test.ts`: no value gives `true`; a saved `false` stays `false` (R3).
- `apps/factory/test/pipeline.test.ts`: the default is `false`; a layer can set `true`; a string value is rejected (R1, R2).
- `apps/factory/test/epic.test.ts` or `epic-workflow.test.ts`: an epic with the default settings ends with only the plan file in `docs/specs/` of the epic branch (R11).

## Out of scope

- Removal of story spec files that earlier epics committed.
- A change of the commit of the plan or of the specs of usual tasks.
- A change of the spec review, the translation, or the approval modes.
