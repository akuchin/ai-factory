## Summary

A code review of `apps/factory`, `packages/shared`, and `apps/dashboard` found a bug (the stop loop of a runner VM has no time limit), wrong layers (core code imports the simulation and HTTP code), very large files, default values in code, dead code, duplicates, a root Docker image, and many comments that break the comment rule.

The epic follows the order of the issue. First, one story fixes the bug and removes the defaults in code, the dead code, and the duplicates. Then one story corrects the layers and adds the import rules. Then three stories split the large files at the same time: the workflows (with the replay tests), the store, and the other files (container agent, config, main, route context). The last story removes the comments and adds the test that stops new comments, because this test fails until all the other work is merged.

Order: `fix-and-cleanup` → `layers` → (`split-workflows`, `split-store`, `split-others`) → `no-comments`.

```mermaid
graph TD
  fix-and-cleanup --> layers
  layers --> split-workflows
  layers --> split-store
  layers --> split-others
  split-workflows --> no-comments
  split-store --> no-comments
  split-others --> no-comments
```

## Story 1: fix-and-cleanup — stop limit of a runner VM, defaults, dead code, duplicates, image

Parts 1 and 3 of the issue. Part 1 is small and also changes `runner/pool.ts` and the defaults, so it is in the same story.

Changes:
- `RunnerPool.stopVm()` (`runner/pool.ts`): a time limit on the stop poll. After the limit: a log message, set the runner state, the next start continues. The limit is a runner setting with a default in `factory.defaults.yaml`.
- Correct or remove the false comments and the comments on the wrong symbol that the issue names.
- Move the named default values to `factory.defaults.yaml` (pool 2000/300000 ms, docker `'missing'`, `MAX_STORIES`, `'-30 days'`, `HISTORY_LIMIT`, `specPath ?? ''`). One named setting or constant for each pair that must agree (runner touch interval and `listRunners(30)`, heartbeat timeout and heartbeat interval). Update `docs/PIPELINE.md` if a pipeline setting changes.
- Remove dead code (`planOf`, `stateQuery`, `EventType`, the aliases `ClaudeCodeSettings`/`CopilotCliSettings`, unused exports). Do not change the order of commands in the workflow history.
- Remove duplicates: one Git author environment, one process run helper, one reload timer, one `.github` rule, prices only from `prices.ts`, one "limit, then wait for Retry" helper, the dashboard stage names from `packages/shared`.
- Multi-stage `Dockerfile`, production dependencies only, not root, with access to the Docker socket.

Acceptance:
- A `RunnerPool` unit test with a fake provider shows that a VM that never reports `stopped` does not block the next start.
- No named default value stays in code; `factory.defaults.yaml` contains each one.
- The replay tests pass with no change to the histories; `sh .ai-factory/check.sh` passes.

## Story 2: layers — ports, domain rules, import rules

Part 2 of the issue.

Changes: `temporal/signals.ts` (signals, queries, `EpicAction`, `PrEvent`); `EPIC_ACTIONS` in `packages/shared/src/api.ts`; `domain/spec-comments.ts` with a result `kind`; comment rules out of `http/routes/comments.ts`; `PullRequestSource` port; `SIMULATED_SHA` in `domain/`; `GitHubClient` and `GitMirror` interfaces; label policy and branch prefix in `domain/`; repository diagnostics in `repo-checker.ts`; story key rules and prompt texts in `domain/story.ts`; `FactTask`/`StateLogRow` out of `db/store.ts`; a query service for the reports filter and the runners route; extended `test/domain-imports.test.ts`.

Acceptance:
- `grep -rn "http/" apps/factory/src/commands` finds nothing; `commands/` imports only `temporal/signals.ts` from `temporal/`.
- Only `agent/simulated*`, `github/simulated*`, and `main.ts` import the simulation files.
- `EpicAction` is defined one time, in `packages/shared`.
- `test/domain-imports.test.ts` checks the rules; HTTP tests pass with the same replies; check passes.

## Story 3: split-workflows — split `temporal/workflows.ts`

Modules: activity options, runtime, spec stage, follow PR, `taskWorkflow`, `epicWorkflow`. Typed next steps instead of flags. Options object for `specStage`. No change in the order of workflow commands.

Acceptance: each file ≤ 600 lines; `taskWorkflow` and `epicWorkflow` < 150 lines; other functions ≤ 120 lines; replay tests pass with no change to the histories.

## Story 4: split-store — split `db/store.ts` by aggregate

Repositories: tasks, runs, spec, comments, PR, runners, repositories, report queries. Change notifications in one place. Row mappers go with their repository.

Acceptance: no file in `db/` > 600 lines, no function > 120 lines; all tests and the check pass.

## Story 5: split-others — container agent, config, main, route context

`agent/contract.ts` (output contract and result parser by role), `agent/inputs.ts`, a separate sync check method (no `checkOnly`); `parseConfigText` split into parse, validate groups, environment, secret names; `main.ts` start split into runners, cleanup, worker, reload listeners; each route module gets only its dependencies. Also any other file in `apps/factory/src` > 600 lines or function > 120 lines, except the files of stories 3 and 4.

Acceptance: these files ≤ 600 lines, functions ≤ 120 lines; HTTP and route-access tests pass with no change; check passes.

## Story 6: no-comments — comment rule and check

Part 5 of the issue: new rule in `AGENTS.md`; remove each comment that is not a tool directive or a `why:` comment in `apps/*/src`, `packages/*/src`, `apps/*/test`; move decisions to `docs/DECISIONS.md`; discriminated union of `AgentInput` by role if needed; remove `# AUTH0_CLIENT_SECRET` from `compose.yaml`; add `apps/factory/test/no-comments.test.ts` with `ts.createScanner` (also `<script>` and `<!-- -->` in `.vue`).

Acceptance: `no-comments.test.ts` passes; fewer than 300 `why:` comments; `AGENTS.md` has the rule; `docs/DECISIONS.md` records the comment decision and the new ports; replay and check pass.
