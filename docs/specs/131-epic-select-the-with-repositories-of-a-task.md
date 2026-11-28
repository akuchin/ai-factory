## Summary

Each run of a task gets a checkout of all `with` repositories, also when the task changes only one of them. This makes large copies to the runner and makes the agents examine code that the task does not change.
The solution: a new pipeline setting `withSelection: all | spec` (default `all`, no change). With `spec`, the spec step (or the plan of an epic) writes `out/repos.json`, a person can change the selection with checkboxes on the spec review page, and each later run gets only `selection ∪ always: true ∪ repositories with the task branch`.
If an agent finds that a repository is missing, it ends the run with the new outcome `needs_repos`, and the factory starts the same run one more time with the added repositories.

Order of the stories:
1. `with-selection`: the setting, the `with` keys `description` and `always`, `out/repos.json`, the database columns, the approval with checkboxes, the set of repositories in `prepareRepository()`, `FACTORY_WITH`, the `repos` of an epic story, and the documents.
2. `needs-repos`: the new run outcome `needs_repos` and the restart of a run. It needs the stored selection of story 1.

The work is split because one code run cannot do and check all of it: it touches the config, the pipeline schema, the database, the workflows with `patched()`, the HTTP API, the dashboard, the agent contract, and a new run outcome in many modules.

```mermaid
graph TD
  A[with-selection: setting, spec selection, approval, run set] --> B[needs-repos: outcome and restart of a run]
```

## Story 1: `with-selection`

Goal: with `withSelection: spec`, the runs after the spec get only the selected `with` repositories. With `all`, nothing changes.

Changes:
- Pipeline setting `withSelection` (schema, `factory.defaults.yaml` = `all`, `packages/shared/src/pipeline.ts` type, `resolvePipeline()` sets `all` for a saved pipeline with no value; do not change `LEGACY_PIPELINE`).
- `WithRepo` in `apps/factory/src/config.ts`: optional `description` and `always`. The short form stays correct. Fallback to the GitHub description.
- Spec and plan prompts list each `with` repository with `path` and `description` and ask for `out/repos.json` (only with `spec`).
- `ROLE_CONTRACTS.spec` gets `out/repos.json`; validation of names (unknown name = run error; no file = all). `PlanFile` stories get optional `repos`.
- Migration: nullable column on `spec_versions` for the agent selection, nullable column on `tasks` for the approved selection (`null` = all).
- `ApproveSpecBody` gets optional `repos`; `approveSpec` in `apps/dashboard/src/api.ts`; checkboxes in `SpecReview.vue` (always and task-branch repositories are checked and disabled). Automatic approval uses the agent selection.
- `prepareRepository()` applies the set; `FACTORY_WITH` for `prepare` and `check`; the run log tells which repositories are in and out.
- Epic: story `repos` apply when the story spec writes no `out/repos.json`.
- New workflow branches behind `patched()`.
- Docs: `docs/PIPELINE.md`, `docs/DECISIONS.md`, `docs/ALTERNATIVES.md`.

Acceptance:
- `withSelection: all`: all runs get all repositories, `out/repos.json` has no effect, the prompt has no selection text.
- `withSelection: spec`: later runs get selection ∪ `always` ∪ repositories with the task branch.
- Approval with `repos` replaces the agent selection; with no `repos` and automatic approval, the agent selection applies.
- No `out/repos.json`: all repositories; unknown name: the run fails with a clear error.
- Epic story `repos` apply as a fallback. A task with no stored selection gets all repositories.
- `FACTORY_WITH` has the paths of the run. The config schema accepts `description`, `always`, and the short form.
- Docs are updated and `pnpm test` passes.

## Story 2: `needs-repos`

Goal: an agent in a code, review, QA, or triage run can ask for a missing repository.

Changes:
- `needs_repos` in `RUN_OUTCOMES` (`packages/shared/src/events.ts`); handle it in `agent/outcome.ts`, `temporal/step-result.ts`, `temporal/workflow/runtime.ts`, `reports/flow.ts`, `agent/simulated.ts`, `agent/sim-script.ts`, and the dashboard.
- The agent writes `out/repos.json` and `needs_repos` in `out/result.json`. The factory adds the repositories to the approved selection of the task and starts the same run again, not as a new round.
- One restart for each run; a second `needs_repos` or an unknown name is a failure with a clear error.
- The prompt tells about `needs_repos` only with `withSelection: spec`. The task page shows each restart with the added repositories.
- New workflow branches behind `patched()`. `docs/PIPELINE.md` tells about the outcome.

Acceptance:
- `needs_repos` adds the repositories and starts the run again one time; the round counter does not change.
- A second `needs_repos` fails the run; an unknown name fails the run.
- With `withSelection: all`, the prompt has no `needs_repos` text.
- The task page shows the restart. `pnpm test` passes.
