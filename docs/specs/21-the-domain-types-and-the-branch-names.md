## Summary

**Problem**
- The shared business types of the factory (a task, an issue, a PR review round) are in the database code. Code that has no relation to the database, for example the GitHub client and the agents, must import the database file to get them.
- The rules for the branch names are in the Temporal file, together with the workflow types.

**Idea**
- We add one new folder for the business types and the branch name rules. This folder depends on nothing in the factory, only on the package that the factory and the dashboard share.
- The database code, the agents, the GitHub client, and the workflow code all import the types from this folder. Thus only the code that really uses the database imports the database file.

**What the agent will do**
1. Add the folder `apps/factory/src/domain/` with four files: the task types, the PR review types, the issue text that the agent gets, and the branch names. Move the types and the three branch functions there with no change.
2. Remove these types from `db/store.ts`, `agent/types.ts`, and `temporal/deps.ts`, with no second export from the old place.
3. Change the imports in all users in `apps/factory/src/` and `apps/factory/test/`.
4. Add a test that reads the import lines and fails if the new folder imports other factory code, or if a file imports the database file only for a business type.
5. Describe the new folder and its import rule in `docs/ARCHITECTURE.md`, and record the decision in `docs/DECISIONS.md`.

**Result**
- Before: the GitHub client, the agents, and the dashboard API code import the database file for types. After: they import the business folder, and the database file is imported only by code that uses the database.
- The behavior of the factory does not change.

**No change**
- The types and the function bodies, the step input and step result types, the pipeline values for old tasks, the database schema, and the Temporal history format.

**Risks and assumptions**
- The types that only the database code makes (the report rows and the stored comments) stay in the database file. The report code and some tests continue to import the database file for them.
- No single index file for the new folder: each user imports the file that it needs.

## Goal

Move the domain types and the branch name functions out of `db/store.ts`, `agent/types.ts`, and `temporal/deps.ts` into a new module `apps/factory/src/domain/`. This is item 1 of the epic #21. It is a move of code only.

## Current behavior

- `apps/factory/src/db/store.ts` declares `IssueRef`, `Task`, `PrReviewInput` (with the private helper `TriageMark`), `PrTestCase`, `TriageResult`, `FollowedPr`, and `NewPrRound` (lines 51-150).
- `apps/factory/src/agent/types.ts` declares `IssueSnapshot` and imports `PrReviewInput`, `PrTestCase`, `TriageResult` from `../db/store`.
- `apps/factory/src/temporal/deps.ts` declares `branchFor`, `branchOf` (with the comment about `factory/epic-<issue>/<key>`), and `epicBranchFor`, and has `export type { Task } from '../db/store'`.
- These files import `db/store` only for a domain type: `agent/types.ts`, `agent/container-agent.ts`, `agent/simulated.ts`, `github/github.ts`, `github/simulated-pr.ts`, `temporal/agent-input.ts`, `temporal/pr-review.ts`, `temporal/step-result.ts`, `temporal/story.ts`, `http/dto.ts`, and the tests `test/poller.test.ts`, `test/route-access.test.ts`, `test/helpers/activities-env.ts`.
- `github/github.ts`, `temporal/story.ts`, `test/events.test.ts`, `test/helpers/container-agent.ts`, `test/helpers/activities-env.ts`, and `agent/container-agent.ts` get `IssueSnapshot` from `agent/types.ts`.
- `temporal/task.ts`, `temporal/agent-input.ts`, `temporal/step-result.ts`, `temporal/epic.ts`, `temporal/agent-step.ts`, `temporal/story.ts`, `http/epic.ts`, and `test/epic.test.ts` get the branch functions from `temporal/deps.ts`. `temporal/agent-input.ts`, `temporal/pull-request.ts`, `temporal/epic.ts`, and `temporal/step-result.ts` get `Task` from `./deps`.

## Required behavior

- The domain types and the branch functions are in `apps/factory/src/domain/`. Each user imports them from there.
- `domain/` imports only `@ai-factory/shared` and other files of `domain/`.
- A file imports `db/store` only when it uses the class `Store`, `STOPPED_RUN_ERROR`, `CHANGES_CHANNEL`, or a store-only type (`FactTask`, `StateLogRow`, `NewRun`, `StoredComment`, a row type).
- The runtime behavior, the JSON values, and the types do not change.

## Requirements

- R1. The file `apps/factory/src/domain/task.ts` exports `Task`, `IssueRef`, and `FollowedPr`.
- R2. The file `apps/factory/src/domain/pr.ts` exports `PrReviewInput`, `PrTestCase`, `TriageResult`, and `NewPrRound`. `TriageMark` moves with them and stays not exported.
- R3. The file `apps/factory/src/domain/issue.ts` exports `IssueSnapshot`.
- R4. The file `apps/factory/src/domain/branches.ts` exports `branchFor`, `branchOf`, and `epicBranchFor`. The comment on `branchOf` stays.
- R5. The moved declarations have the same fields, the same comments, and the same function bodies as before.
- R6. The files of `domain/` import only from `@ai-factory/shared` and from `./<file>` in `domain/`.
- R7. `db/store.ts`, `agent/types.ts`, and `temporal/deps.ts` do not declare and do not export again a moved name. `deps.ts` has no `export type { Task }`.
- R8. No file in `apps/factory/src/` or `apps/factory/test/` outside `src/db/` imports a moved name from `db/store`, `agent/types`, or `temporal/deps`.
- R9. A file outside `src/db/` that imports `db/store` uses at least one of: `Store`, `STOPPED_RUN_ERROR`, `CHANGES_CHANNEL`, `FactTask`, `StateLogRow`, `NewRun`, `StoredComment`.
- R10. A new test `apps/factory/test/domain-imports.test.ts` checks R6, R8, and R9 on the source files, and fails when one of them is false.
- R11. `docs/ARCHITECTURE.md` tells about `domain/` and its import rule. `docs/DECISIONS.md` has a new section for the decision.
- R12. `StepResult`, `StepInput`, `LEGACY_PIPELINE`, and `packages/shared` do not change.
- R13. The type check, the lint, and all tests pass.

## Design

```mermaid
flowchart LR
    shared["@ai-factory/shared"]
    domain["domain/<br/>task, pr, issue, branches"]
    db["db/store.ts"]
    agent["agent/"]
    github["github/"]
    temporal["temporal/"]
    http["http/"]
    domain --> shared
    db --> domain
    agent --> domain
    github --> domain
    temporal --> domain
    http --> domain
    temporal --> db
    http --> db
```

Files of `domain/`:

| File | Contents | Imports |
|---|---|---|
| `task.ts` | `IssueRef`, `Task`, `FollowedPr` | `@ai-factory/shared` (`TaskKind`, `TaskState`, `EpicStory`, `WithPrDto`) |
| `pr.ts` | `TriageMark` (local), `PrReviewInput`, `PrTestCase`, `TriageResult`, `NewPrRound` | `@ai-factory/shared` (`TriageKind`) |
| `issue.ts` | `IssueSnapshot` | none |
| `branches.ts` | `branchFor`, `branchOf`, `epicBranchFor` | `type Task` from `./task` |

Changes of the imports:

- `db/store.ts`: import the moved types from `../domain/task` and `../domain/pr`, because the `Store` methods use them. Remove the shared imports that only the moved types used, so that the lint is clean.
- `agent/types.ts`: import from `../domain/pr` and `../domain/issue`. `AgentInput.issue` keeps the type `IssueSnapshot`.
- `temporal/deps.ts`: import `Task` from `../domain/task` for `Deps` and `requireTask`. Remove the branch functions and the re-export.
- Each user in "Current behavior" imports from the matching `domain/` file. A file that imported `Store` together with `Task` (for example `http/server.ts`, `http/epic.ts`, `temporal/deps.ts`, `test/http.test.ts`, `test/task-types.test.ts`, `test/helpers/typed-fakes.ts`) keeps the `db/store` import for `Store` and gets `Task` from `domain/task`.
- Use `import type` for the types. `branches.ts` exports values, so its users use a normal import.

The test of R10 reads each `.ts` file under `apps/factory/src/` and `apps/factory/test/` with `fs`, finds the `import ... from '...'` statements (also on many lines), and resolves the relative path. It checks:

1. Each import in `src/domain/` is `@ai-factory/shared` or starts with `./`.
2. An import from `db/store` outside `src/db/` names none of the moved names, and names at least one allowed name of R9.
3. An import from `agent/types` or `temporal/deps` names no moved name.

The move does not change a JSON value or a Temporal payload: types do not exist at runtime, and the branch functions have the same bodies.

## Tests

- New `test/domain-imports.test.ts` (R6, R8, R9, R10). A manual check: a temporary import of `../db/store` in `domain/task.ts` makes the test fail.
- The existing `test/epic.test.ts` checks of `branchOf` and `epicBranchFor` import from `../src/domain/branches` and pass with no other change (R4, R5).
- `pnpm` type check, lint, and the full test suite of `apps/factory` pass (R13). This shows that no type changed (R5, R12).
- `git diff --stat` shows no change in `packages/shared/` (R12).

## Out of scope

- `resolvePipeline()` and the removal of `?? LEGACY_PIPELINE` (story `resolve-pipeline`).
- The role types of `StepResult` and `StepInput` (story `step-result-types`).
- A move of the store-only types, of `CheckResult`, `SpecMode`, `Deps`, or of the other functions of `temporal/deps.ts`.
- A change of a type, a field, a comment text, or a function body.
