## Summary

**Problem**
- The same rule or text is in two to seven places (protected folders, pipeline file check, token check, label colors, log text limits). A change in one copy only makes the factory and the dashboard behave differently.

**Idea**
- Each rule and each repeated text gets one named definition, and all places use it. Rules for both apps go to the shared package (the code that the factory and the dashboard both import). The behavior stays the same; a check that is stricter on purpose gets a comment with the reason.

**What the agent will do**
1. Move the protected folder list to `packages/shared` and derive the three folder checks from it, so one list controls what the agents must not change.
2. Add one function in `apps/factory/src/pipeline/load.ts` that gives the pipeline or the error text, so the task start and the repository check share it.
3. Add shared types and constants (problem actions, "ok" answer, report period, task state groups, label colors) in `packages/shared/src` and use them in both apps.
4. Add helpers for the branch reference, the short commit ID, and the token variable check, and constants for the "factory stopped" error and the agent image.
5. Add `apps/factory/src/agent/text.ts` with the text cut, the cost rounding, and named text limits, and move the agent stream types to `agent/types.ts`.

**Result**
- One rule in many copies → one rule in one place.

**No change**
- Factory and dashboard behavior, HTTP answers, pipeline file format and default values, `docs/PIPELINE.md`, `docs/DECISIONS.md`.

**Risks and assumptions**
- The two agent log parsers pick the tool input field in a different sequence; one sequence is used for both.
- The error for a bad secret name in the pipeline file gets the text of the factory configuration.

## Goal

Each rule and each literal in the list of issue #44 has one definition. The code behavior stays the same.

## Current behavior

The line numbers in the issue are old. The current places are:

- Protected folders: `PROTECTED_PATHS` in `apps/factory/src/temporal/deps.ts:48` (`.ai-factory/`, `.github/workflows/`). `specPath` in `apps/factory/src/pipeline/load.ts:37` rejects `.ai-factory/` and all of `.github/`. `WithPath` in `apps/factory/src/config.ts:17` rejects the folder names `.git`, `.github`, `.ai-factory`.
- Pipeline build with `PipelineError` handling: `apps/factory/src/temporal/task.ts:37-51` and `apps/factory/src/repo-checker.ts:51-63`.
- Secret name regex: `pipeline/load.ts:23` repeats `SecretName` (`config.ts:24`).
- `'change_spec' | 'continue'`: `http/bodies.ts:17`, `apps/dashboard/src/api.ts:41`, `ProblemPanel.vue:27`. `SpecProblemAction` is in `packages/shared/src/spec.ts:8`. The `{ ok: true }` answers in `apps/dashboard/src/api.ts` have no named type. The comment request type is written inline in `apps/dashboard/src/api.ts:32`.
- `ATTENTION` in `BoardView.vue:64` (`spec_review`, `needs_spec_change`, `failed`, `stopped`). `ATTENTION_STATES` in `TaskView.vue:23` (`needs_spec_change`, `failed`, `stopped`): the states that show `task.error`.
- `'-30 days'`: `http/server.ts:478` and `ReportsView.vue:17-18`. `?? 3` in `ProblemPanel.vue:18` repeats `maxSpecChanges: 3` of `defaultPipeline()` (`packages/shared/src/pipeline.ts:97`).
- Label colors: `ensureLabel()` in `github/github.ts:185` has the colors as literals. `TASK_STATE_INFO` (`packages/shared/src/states.ts:24`) has the labels but no colors.
- Token variable check: `git/mirror.ts:57`, `github/github.ts:58` (throw), `github/github.ts:233-236` and `github/github.ts:339-342` (check result).
- `` `refs/remotes/origin/${defaultBranch}` ``: `step-result.ts:105`, `task.ts:77`, `git/mirror.ts:114,118`, `agent-input.ts:50`, `pull-request.ts:33`.
- `.slice(0, 7)` on a SHA: `step-result.ts:102`, `task.ts:42,85`, `github/pr.ts:86`, `agent-input.ts:33,35,159`, `SpecReview.vue:164,172`, `TaskView.vue:142,149`.
- `'The factory stopped during the run.'`: `db/store.ts:281,292` (in SQL), `temporal/run-control.ts:139`, and a longer variant in `temporal/agent-step.ts:42`.
- `'factory/agent-base:1'`: `config.ts:80,100`.
- Text limits: `MAX_TEXT = 4000` and `clip` in both `agent/claude-stream.ts:13-17` and `agent/copilot-stream.ts:6-10`; 1000 and 2000 in both parsers; `container-agent.ts:261` (4000), `:430` (500); `outcome.ts:38` (300). `describeInput` is in both parsers with a different field sequence. The 4-decimal rounding is in `prices.ts:55`, `copilot-stream.ts:14`, `simulated.ts:307`.
- `AgentStream` and `AgentStreamResult` are in `agent/container-agent.ts:42-55`. `ClaudeStreamParser` does not declare `implements AgentStream`; `CopilotStreamParser` does.

## Required behavior

All the definitions above exist one time. All the old places use them. Each test that passes now passes after the change, with no change of the expected values, except the secret name error text (R4).

## Requirements

- R1. `packages/shared` exports `PROTECTED_DIRS = ['.ai-factory/', '.github/workflows/'] as const`. `temporal/deps.ts` has no own list. The protected file finding in `step-result.ts` uses `PROTECTED_DIRS`.
- R2. `specPath` in `pipeline/load.ts` and `WithPath` in `config.ts` derive their forbidden values from `PROTECTED_DIRS`: the top folder of each entry (`.ai-factory`, `.github`). `WithPath` also rejects `.git`. Each of the two checks has a short comment that tells why it is stricter than `PROTECTED_DIRS` (it rejects all of `.github/`). The accepted and rejected values are the same as now.
- R3. `pipeline/load.ts` exports `tryBuildPipeline(text, options)` with the same options as `buildPipeline`. It returns `{ ok: true, pipeline }` or `{ ok: false, error }` for a `PipelineError`, and throws all other errors. `temporal/task.ts` and `repo-checker.ts` use it and have no `PipelineError` handling of their own.
- R4. The `secrets` list in `pipeline/load.ts` uses `z.array(SecretName)` from `config.ts`. The duplicate check stays.
- R5. `packages/shared` exports:
  - `RESOLVE_ACTIONS = ['change_spec', 'continue'] as const` and `type ResolveAction`, a subset of `SpecProblemAction`. `http/bodies.ts` uses `z.enum(RESOLVE_ACTIONS)`. `apps/dashboard/src/api.ts` and `ProblemPanel.vue` use `ResolveAction`.
  - `interface NewCommentRequest { version: number; blockId: string; body: string }`, used by `api.addComment`. `NewCommentBody` in `http/bodies.ts` stays the server check (it accepts a missing `blockId`).
  - `type OkDto = { ok: true }`, used by each `request<{ ok: true }>` in `apps/dashboard/src/api.ts`.
  - `DEFAULT_REPORT_FROM = '-30 days'`, used by `http/server.ts` and `ReportsView.vue`. The list of presets in `ReportsView.vue` uses the constant for its 30-day entry.
  - `NEEDS_PERSON_STATES` (the current `ATTENTION` set) and `ERROR_SHOWN_STATES` (the current `ATTENTION_STATES` set), in `states.ts`. `BoardView.vue` and `TaskView.vue` use them and have no own lists.
  - `DEFAULT_MAX_SPEC_CHANGES = 3`. `defaultPipeline()` and `ProblemPanel.vue` use it. The value stays 3.
- R6. `TaskStateInfo` has a `color` field: `failed` `d73a4a`, `pr_ready` `0e8a16`, all other states `c5def5`. `ensureLabel()` in `github.ts` gets the color from `TASK_STATE_INFO` by the label name, and uses `c5def5` for a label that is not in the table.
- R7. `packages/shared` exports `shortSha(sha)` (the first 7 characters). All places in the list use it, also the dashboard.
- R8. The factory has `originRef(branch)` that returns `refs/remotes/origin/<branch>`. All places in the list use it, also the refspec in `git/mirror.ts:114`.
- R9. The factory has `envNotSetMessage(name)` and `requireEnv(env, name)`. `requireEnv` returns the value, or throws an `Error` with `envNotSetMessage(name)`. `git/mirror.ts` and `github.ts:58` use `requireEnv`. The two checks in `github.ts` use `envNotSetMessage` (the with-repository check keeps its prefix `<repo>: ` and its lowercase start).
- R10. One exported constant has the text `'The factory stopped during the run.'`. `db/store.ts` (as a query parameter, not in the SQL text), `run-control.ts`, and `agent-step.ts` (the constant plus `' Temporal starts the step again.'`) use it.
- R11. `config.ts` has one constant `AGENT_BASE_IMAGE = 'factory/agent-base:1'` for both agent defaults.
- R12. `agent/text.ts` exports `clip(text, max)`, `describeToolInput(input: unknown)`, `roundUsd(n)` (4 decimals), and named limits for 4000, 2000, 1000, 500, 300. Both stream parsers, `container-agent.ts`, `outcome.ts`, `prices.ts`, and `simulated.ts` use them and have no own copies.
- R13. `AgentStream` and `AgentStreamResult` are in `agent/types.ts`. All imports use the new place. `ClaudeStreamParser` declares `implements AgentStream`.
- R14. The lint, the type check, and all tests of the project pass.

## Design

- Shared package: `PROTECTED_DIRS` and `DEFAULT_MAX_SPEC_CHANGES` in `pipeline.ts`; `RESOLVE_ACTIONS`, `ResolveAction` in `spec.ts`; `NewCommentRequest`, `OkDto` in `api.ts`; `DEFAULT_REPORT_FROM` in `period.ts`; the state groups and `color` in `states.ts`; `shortSha` in a place that `index.ts` exports. `index.ts` already exports these files.
- Factory: `originRef` in `git/mirror.ts` (the mirror owns the remote references). `requireEnv` and `envNotSetMessage` in a new file `apps/factory/src/env.ts`. The stopped-run text in `db/store.ts`, exported, because the store writes it in the database.
- The top folders for R2: `PROTECTED_DIRS.map((d) => d.split('/')[0])`.
- `describeToolInput` takes `unknown` (the Copilot form) and uses the field sequence `command`, `file_path`, `path`, `pattern`, `url`, `description`.
- `container-agent.ts` does not re-export the stream types. Change the imports in `claude-code.ts`, `copilot-cli.ts`, `copilot-stream.ts`, `claude-stream.ts`, and the tests.
- No pipeline setting value changes, so `docs/PIPELINE.md` stays. No decision of `docs/DECISIONS.md` changes.
- Do not add comments that only repeat the names. Remove the comments that the change makes false.

```mermaid
flowchart LR
  shared[packages/shared] --> factory[apps/factory]
  shared --> dashboard[apps/dashboard]
  text[agent/text.ts] --> parsers[stream parsers]
  text --> ca[container-agent.ts]
  env[env.ts] --> mirror[git/mirror.ts]
  env --> gh[github/github.ts]
```

## Tests

- T1 (R1, R2): `config.test.ts`: `with` paths `.git`, `.github`, `.ai-factory` are rejected; `docs` is accepted. `pipeline.test.ts`: `specPath` `.github/x.md` and `.ai-factory/x.md` are rejected; `docs/specs/x.md` is accepted. The protected file finding text names both folders.
- T2 (R3): `tryBuildPipeline` with bad YAML gives `ok: false` and the error text; with a correct file gives `ok: true`; a read error that is not a `PipelineError` throws.
- T3 (R4): a pipeline file with secret `Bad_Name` is rejected; `good-name` is accepted.
- T4 (R6): each state of `TASK_STATE_INFO` has a 6-digit hex color; `failed` and `pr_ready` have their colors. A `github.test.ts` case: `ensureLabel` for `factory-failed` sends `d73a4a`.
- T5 (R7, R8, R9): `shortSha('0123456789')` is `'0123456'`; `originRef('main')` is `'refs/remotes/origin/main'`; `requireEnv` returns a set value and throws with the text "The environment variable X is not set." for a missing one.
- T6 (R12): `clip` keeps a short text, and cuts a long text with the "more characters" note; `describeToolInput` picks `command`, falls back to JSON, and handles a non-object; `roundUsd(0.123456)` is `0.1235`.
- T7 (R14): the existing tests pass with no change of the expected values, except the secret error text if a test checks it.

## Out of scope

- Other literals that the issue does not list, for example the 500 limit in `pipeline/mermaid.ts` and the warning in `main.ts:41`.
- A change of the behavior, the texts (except R4), the HTTP API, or the pipeline file format.
