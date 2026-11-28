## Summary

**Problem**
- After a person approves a spec, the factory always commits the spec of a usual task and the plan of an epic to the repository. Some teams do not want these documents in their repository.

**Idea**
- The spec is already in the factory database, and the agents get it from there, not from the repository. Stories can already skip the spec commit.
- We add one pipeline switch (on by default). When a team turns it off, the factory makes the task branch or the epic branch with no spec commit, as it does now for a story, and the PR shows only the spec version and the link to the task page.

**What the agent will do**
1. Add the switch to the pipeline schema, to the shared pipeline type, and to the defaults file (`apps/factory/factory.defaults.yaml`), so that each settings layer can set it.
2. Change the central "does this task commit its spec" check in `apps/factory/src/temporal/deps.ts`, so that the switch turns off the commit for a usual task, an epic, and a story.
3. Change the epic start in `apps/factory/src/temporal/epic.ts`, so that with the switch off the epic branch starts at the tip of the default branch with no plan commit.
4. Add tests for the two modes and for old tasks.
5. Update `docs/PIPELINE.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md`.

**Result**
- Before: each approved spec and plan becomes a file in the PR. → After: with the switch off, the PR has no spec or plan file; the PR text shows the spec version and the task page link.
- With the switch on (the default), nothing changes.

**No change**
- The agents still get the approved spec from the database. The task page, the spec history, and the approval flow do not change. Old tasks keep their current behaviour.

**Risks and assumptions**
- The switch off also turns off the story spec commit, also when the story setting is on (as the issue asks).
- The spec path stays stored as a label with no file, as for a story now.

## Goal

Add a pipeline setting `commitSpec` (default `true`). With `false`, the factory commits no spec file and no plan file for any kind of task.

## Current behavior

- `commitsSpec()` in `apps/factory/src/temporal/deps.ts:148` gives `true` for each kind except `story`. For a story it gives `epic.commitStorySpecs` (and `true` for a task with no saved pipeline).
- `commitSpec()` in `apps/factory/src/temporal/task.ts` calls `mirror.commitFile()` when `commitsSpec()` is `true`. Else it calls `mirror.createBranch()` at `originRef(baseBranch)`. `createBranch()` keeps the branch when it already exists. Then it calls `setTaskBranch()` and `setApprovedSpec()` with the SHA.
- `startEpic()` in `apps/factory/src/temporal/epic.ts` creates or sets the epic branch in each target repository. For the main repository (`t.key === null`) it always calls `mirror.commitFile()` with the plan, then `setTaskBranch()` and `setApprovedSpec()`. It pushes when `head !== remote`.
- `approvedSpecLink()` in `apps/factory/src/temporal/pull-request.ts` uses `commitsSpec()`. When it is `false`, it gives `path: null` and `url: null`. `apps/factory/src/github/pr.ts` then shows the version and the task page link with no file link.
- The prompts and the agent input do not refer to a spec file in the repository. The agents get `in/spec.md` from the database.

## Required behavior

- `commitSpec: true`: the current behaviour.
- `commitSpec: false`:
  - A usual task: no spec commit. The task branch is created at the tip of the base branch, or keeps its current tip. The approval records this SHA. A new spec version after a spec change follows the same rule.
  - An epic: no plan commit. The epic branch of the main repository is created at the tip of the default branch and pushed, as for a `with` repository now. The approval and the task branch record the tip.
  - A story: no spec commit, also with `epic.commitStorySpecs: true`.
  - The PR of a usual task, a story PR, and the final PR of an epic show the spec version and the task page link, with no file link.
- A saved pipeline with no `commitSpec` acts as `true`.

## Requirements

- R1. The pipeline schema (`Settings` in `apps/factory/src/pipeline/schema.ts`) has `commitSpec: z.boolean()`. Each layer (`factory.defaults.yaml`, `factory.yaml` of the factory and of a repository, `.ai-factory/pipeline.yaml`) can set it. A value that is not a boolean gives a schema error.
- R2. `apps/factory/factory.defaults.yaml` has `commitSpec: true` under `pipeline`, with a comment that tells how to set the value.
- R3. The merged pipeline (`mergePipeline()` in `apps/factory/src/pipeline/load.ts`) contains `commitSpec`.
- R4. `Pipeline` in `packages/shared/src/pipeline.ts` has `commitSpec?: boolean`. `ResolvedPipeline` has `commitSpec: boolean`. `resolvePipeline()` gives `true` when the value is absent. `LEGACY_PIPELINE` does not change.
- R5. `commitsSpec(task, pipeline)` gives:
  - `true` when `pipeline` is `null`;
  - `false` when the resolved `commitSpec` is `false`, for each kind;
  - else the current result (`true` for a non-story, `epic.commitStorySpecs` for a story).
- R6. `commitSpec()` of a usual task with `commitSpec: false` makes no commit. The task branch is at the tip of the base branch. `approvedSpec` has the version, the path, and this SHA.
- R7. `startEpic()` with `commitSpec: false` makes no plan commit. The epic branch of the main repository is at the tip of the default branch, it is pushed when it is new, and `setTaskBranch()` and `setApprovedSpec()` get this tip.
- R8. `startEpic()` with `commitSpec: true` (or no saved value) commits the plan as now.
- R9. With `commitSpec: false`, the PR body of a usual task and the final PR of an epic have no file link and have the spec version and the task page link.
- R10. A task that started before the change (saved pipeline with no `commitSpec`) commits its spec or plan as now.
- R11. `docs/PIPELINE.md` has `commitSpec` in the table of the general settings and in the config example. The "Epics" section and the row of `epic.commitStorySpecs` tell that `commitSpec: false` turns off all spec commits.
- R12. `docs/DECISIONS.md` has a new decision near "Story specs stay in the factory", with the date 2026-11-28 and the reason. The row "A usual task always commits its spec" in `docs/PIPELINE.md` is corrected.
- R13. `docs/ALTERNATIVES.md` has the two approaches that were not selected (see Design).
- R14. `pnpm test` passes, including `apps/factory/test/no-comments.test.ts`.

## Design

```mermaid
flowchart TD
  A[Spec or plan approved] --> B{commitsSpec}
  B -- pipeline is null --> C[Commit the file]
  B -- commitSpec false --> D[Create the branch at the base tip, no commit]
  B -- story and commitStorySpecs false --> D
  B -- else --> C
  C --> E[setTaskBranch and setApprovedSpec with the SHA]
  D --> E
  E --> F[PR body: file link only when committed]
```

- `packages/shared/src/pipeline.ts`: add `commitSpec?: boolean` to `Pipeline`. Add `'commitSpec'` to the `Omit` list of `ResolvedPipeline` and `commitSpec: boolean` to it. In `resolvePipeline()`: `commitSpec: p.commitSpec ?? true`. Reason for `true`: a task from before the setting committed its spec, and a replay must not change. This is the same rule as `commitStorySpecs: true` in `resolvePipeline()`.
- `apps/factory/src/pipeline/schema.ts`: add `commitSpec: z.boolean()` to `Settings`. No cap is necessary.
- `apps/factory/src/pipeline/load.ts`: add `commitSpec: m.commitSpec` to the merged pipeline.
- `apps/factory/factory.defaults.yaml`: add near `specPath`:
  `# false: the factory commits no spec and no plan file. The spec stays on the task page.` and `commitSpec: true`.
- `apps/factory/src/temporal/deps.ts`:
  ```ts
  export function commitsSpec(task: Pick<Task, 'kind'>, pipeline: Pipeline | null): boolean {
    if (!pipeline) return true;
    const resolved = resolvePipeline(pipeline);
    return resolved.commitSpec && (task.kind !== 'story' || resolved.epic.commitStorySpecs);
  }
  ```
- `apps/factory/src/temporal/task.ts`: no change. The current `createBranch()` path of a story covers a usual task with `commitsSpec() === false`.
- `apps/factory/src/temporal/epic.ts` (`startEpic()`): for `t.key === null`, call `mirror.commitFile()` only when `commitsSpec(task, pipeline)` is `true`. Else keep `head` (the remote tip or the tip of the new branch). Call `setTaskBranch()` and `setApprovedSpec()` with `head` in the two cases. The current `head !== remote` check pushes a new branch.
- `apps/factory/src/temporal/pull-request.ts` and `apps/factory/src/github/pr.ts`: no change. They already use `commitsSpec()` and support `path: null`.
- Prompts and agent input: no change; they do not refer to a spec file in the repository.
- `docs/ALTERNATIVES.md`:
  - `specCommit: file | pr | none` (the spec in a collapsed block of the PR description). Not selected: the PR description has a size limit, and a large plan does not fit.
  - `specCommit: all | plans | none` in place of `epic.commitStorySpecs`. Not selected: the schema is strict, and old `factory.yaml` and `pipeline.yaml` files with `commitStorySpecs` would fail.

## Tests

- `apps/factory/test/resolve-pipeline.test.ts`: a pipeline with no `commitSpec` resolves to `true`; `false` stays `false`.
- Schema test: `commitSpec: "no"` in a layer gives an error; `commitSpec: false` in `.ai-factory/pipeline.yaml` is accepted and merged.
- `commitsSpec()` unit cases: `null` pipeline → `true`; `commitSpec: false` with each kind (`task`, `epic`, `story` with `commitStorySpecs: true`) → `false`; `commitSpec: true` → current results.
- `apps/factory/test/pull-request.test.ts` (same setup as the S1 story test):
  - A usual task with `commitSpec: false`: no spec commit on the branch, the branch is at the tip of the base branch, and `approvedSpec` has the version, the path, and the SHA.
  - A story with `commitSpec: false` and `commitStorySpecs: true`: no spec commit.
  - A usual task with `commitSpec: true` and with no `commitSpec`: the spec is committed.
  - The PR body with `commitSpec: false`: no file link; the spec version and the task page link are there.
- Epic test: `startEpic()` with `commitSpec: false`: no plan commit; the epic branch is pushed at the tip of the default branch; `approvedSpec.sha` is this tip. With `commitSpec: true`: the plan is committed as now.

## Out of scope

- A removal or a rename of `epic.commitStorySpecs`.
- Putting the spec in the PR description.
- A removal of spec files that earlier tasks committed.
- Changes to the task page or to the agent input.
