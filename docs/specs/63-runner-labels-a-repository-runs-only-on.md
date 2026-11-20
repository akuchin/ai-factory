## Summary

**Problem**
- All repositories share all runners, so the operator cannot send a repository to a runner with special tools or network. With no fitting runner the run fails; a runner change needs a restart.

**Idea**
- Each runner and each repository gets a list of tags ("labels"); the runner name is also a tag. A run uses only a runner that has all tags of its repository. With no such runner the run waits with "No runners" and does not fail; the tags are read again at each settings reload, so the run continues with no restart.

**What the agent will do**
1. Add the tag lists to the runner and repository settings in `apps/factory/src/config.ts` and `apps/factory/factory.defaults.yaml`.
2. Change the runner pool (`apps/factory/src/runner/pool.ts`) and the slot request of a run (`apps/factory/src/temporal/agent-step.ts`), so that a run with no fitting runner waits and shows "No runners".
3. Change the reload (`apps/factory/src/settings/service.ts`), so that a change of only tags applies at once with no restart.
4. Show the tags and the fitting runners on the "Repositories" and "Runners" pages, and "No runners" on the board card and the task page.
5. Update `README.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md`.

**Result**
- Any free runner → only a runner with all tags; failed run → waiting run with "No runners"; restart for a tag change → reload.

**No change**
- A real agent still runs only on a Docker runner; the least busy runner is still selected. A new runner, or a change of its host, slots, or VM settings, still needs a restart. The GitHub issue label of a repository ("factory") does not change.

**Risks and assumptions**
- After the update, a repository with no tags gets "No runners": the operator must add tags first (the simulation uses the name of the simulated runner).
- The new repository key `labels` is near the existing key `label`; the documents tell the difference.
- The "No runners" text is kept on the run in the database; this needs one migration.
- This extends the decision "Runners" in `docs/DECISIONS.md`: a run can wait because no runner fits, not only for a free slot.

## Goal

The operator can send the tasks of a repository only to the runners that have the necessary tools or network. A missing runner does not fail a run, and a label change needs no restart.

## Current behavior

- `withRunnerSlot()` in `apps/factory/src/temporal/agent-step.ts` calls `pool.acquire()` with a filter that checks only the runner type (`agentTraits(run.agent).requiredRunnerType`).
- `RunnerPool.acquire()` in `apps/factory/src/runner/pool.ts` throws "No runner in factory.yaml can run this agent." when no runner passes the filter. The run fails.
- `RunnerPool.runners` is fixed at the start in `apps/factory/src/main.ts`.
- `runners` is in `RESTART_KEYS` in `apps/factory/src/config.ts`. `SettingsService.check()` in `apps/factory/src/settings/service.ts` keeps the current value of each key in `KEPT` (the restart keys) in the new configuration. A change of a runner applies only after a restart.
- `RunnerDto` and `RepositoryDto` in `packages/shared/src/api.ts` have no labels.

## Required behavior

- A runner has a list `labels`. Its name is always one of its labels.
- A repository has a list `labels`.
- A runner matches a repository when the label set of the runner (its `labels` and its name) contains all labels of the repository. An empty list on a repository matches no runner.
- A runner can take a run when it passes the type check and the label check.
- When no runner can take the run, the run waits. The run log, the board card, and the task page show `No runners (labels: <labels of the repository>)`. For an empty list: `No runners (labels: none)`.
- At each try to get a slot, the run reads the labels of its repository and of the runners from the current configuration.
- A reload that changes only `runners[].labels` or `repositories[].labels` applies at once. It does not list `runners` in `restart`.
- A run that has a slot keeps it after a change of the labels.

## Requirements

- R1. `runners[].labels` is an optional list of texts. The default `labels: []` is in `defaults.runner` of `apps/factory/factory.defaults.yaml`. The code has no default value.
- R2. `repositories[].labels` is an optional list of texts. The default `labels: []` is in `defaults.repository` of `apps/factory/factory.defaults.yaml`.
- R3. A runner with `[linux, dind, java]` matches a repository with `[java, dind]`. A runner with `[linux]` does not match a repository with `[linux, dind]`.
- R4. A repository with `labels: [server]` matches only the runner with the name `server` (when no other runner has the label `server`).
- R5. A repository with no `labels` or with `labels: []` matches no runner.
- R6. A run with a real agent uses only a runner of the type `docker`, and only a runner that matches its repository.
- R7. When no runner passes the two checks, `acquire()` does not throw. The run waits, sends heartbeats, and stops when its signal aborts.
- R8. While a run waits with no matching runner, the run log has one line `No runners (labels: java, dind).`, and the run has the same text in a new field `waitingFor`. The text is cleared when the run gets a slot. A change of the text (after a reload) writes a new log line.
- R9. A waiting run gets a slot after a reload adds the missing label to a runner, or adds the labels to the repository, with no restart.
- R10. A reload that changes only `runners[].labels` applies the new labels to the pool, lists `runners` in `changed`, and does not list `runners` in `restart`.
- R11. A reload that adds or removes a runner, or changes `type`, `host`, `slots`, `pull`, or `power` of a runner, still lists `runners` in `restart`, and the pool keeps the old runners and labels.
- R12. A run that has a slot continues on its runner after a reload that removes the matching label.
- R13. `RunnerDto` has `labels: string[]` (the configured labels, with no name). `RepositoryDto` has `labels: string[]` and `runners: string[]` (the names of the matching runners, with the type check for the agent of the repository not applied).
- R14. After a reload that changes labels, the factory sends a `runners` and a `repositories` stream message.
- R15. The "Repositories" page shows the labels of each repository and its matching runners with the slots (busy and total) and the state. With no matching runner it shows "No runners".
- R16. The "Runners" page shows the labels of each runner.
- R17. The board card and the task page show the `waitingFor` text of the active run.
- R18. `README.md` and the comments of `factory.defaults.yaml` tell the migration step: add `labels` to each repository before the update; for the simulation use `labels: [sim-1]`. They tell the difference between `label` (the GitHub issue label) and `labels` (the runner labels).
- R19. `docs/DECISIONS.md` has a new decision in "Runners". `docs/ALTERNATIVES.md` has the four rejected approaches of the issue.

## Design

```mermaid
flowchart TD
  A[Run asks for a slot] --> B[Read repository labels from current config]
  B --> C{Runner passes type check and label check?}
  C -- none --> D[Set waitingFor: No runners, wait 1 s]
  D --> B
  C -- some, no free slot --> E[Wait for a slot or a VM start]
  E --> B
  C -- free slot --> F[Clear waitingFor, take least busy runner]
  R[Reload of factory.yaml] --> P[Pool gets new runner labels]
  P -.-> C
```

### Configuration (`apps/factory/src/config.ts`, `factory.defaults.yaml`)

- Add `labels: z.array(z.string().min(1))` to the runner schema and to the repository schema. Add `labels: []` to `defaults.runner` and `defaults.repository`.
- Add `labels` to the commented examples of `runners` and `repositories`, with a comment that tells the rule "all labels" and the name as a label.
- Add a pure function, for example `runnerMatches(runner: { name: string; labels: string[] }, repoLabels: string[]): boolean`, in a place that the pool, the API, and the tests can import (for example `apps/factory/src/runner/labels.ts`). It returns false for an empty `repoLabels`.
- A function `noRunnersText(repoLabels)` gives `No runners (labels: java, dind)` or `No runners (labels: none)`.

### Pool (`apps/factory/src/runner/pool.ts`)

- The pool keeps a map from the runner name to its labels. The constructor gets the start labels. A new method `setLabels(labels: Map<string, string[]>)` replaces the map. A method `labelsOf(name)` gives the labels for the checks.
- Change the `accepts` filter to get the labels too, for example `accepts(r: Runner, labels: string[])`, or let the caller read `pool.labelsOf()`. The filter is called again at each loop step, so a closure that reads the current configuration sees each reload.
- Remove the throw at the start of `acquire()`. Add an optional callback `onNoMatch(noMatch: boolean)` that `acquire()` calls when the state "no runner passes the filter" begins or ends.
- With no matching runner, `acquire()` does not call `failIfBroken()` and `beginBringUp()` for this waiter; it waits 1 s and tries again. The power logic (an idle VM stops when no waiter accepts it) uses the same filter, so a VM does not start for a run that it does not match.
- A lease does not check the labels again. A change of the labels does not affect a run that has a slot.

### Run (`apps/factory/src/temporal/agent-step.ts`)

- `withRunnerSlot()` builds the filter: the type check as now, and `runnerMatches(r, labels of the repository)`. It reads the repository from `deps.config` at each call of the filter. `deps.config` is a getter of `holder.current()` in `main.ts`, so it gives the current configuration.
- On `onNoMatch(true)`: emit the log line `No runners (labels: ...).` and write `waitingFor` on the run through the store. On `onNoMatch(false)`: clear `waitingFor`. Emit a new line only when the text changes.

### Store and database

- A new migration in `apps/factory/src/db/migrations.ts` adds the column `waiting_for text` (null) to `runs`. A new store method sets and clears it, and sends a `tasks` stream message.
- `RunDto` gets `waitingFor: string | null`. `TaskDto` gets `activeRunWaitingFor: string | null` from the active run, for the board card.

### Reload (`apps/factory/src/settings/service.ts`, `main.ts`)

- In `check()`, compare `runners` with the `labels` of each runner removed. When the lists are equal with no labels and different with labels, `changed` gets `runners`, `restart` does not get it, and `next.runners` is `fresh.runners` (not the kept value). In all other cases `runners` stays a restart key and keeps the current value.
- In `main.ts`, a `holder.onReplace` listener calls `pool.setLabels()` with the labels of `next.runners` and sends a `runners` and a `repositories` stream message when the runner labels or the repository labels changed.

### API and dashboard

- `RunnerDto.labels` comes from the current configuration, not from the database. `RepositoryDto.labels` and `RepositoryDto.runners` come from the current configuration and `runnerMatches()`.
- `RepositoriesView.vue`: a "Runners" column or block with the labels, and the matching runners with `busy/slots` and the state from the runner list; else "No runners".
- `RunnersView.vue`: the labels of each runner.
- `LaneCard.vue` (the board card) and `TaskView.vue`: show the `waitingFor` text of the active run when it is not null.

### Documents

- `docs/DECISIONS.md`, section "Runners": the labels, the rule "all labels", the name as a label, an empty list matches no runner, "No runners" is a wait state, the labels apply at a reload with no restart.
- `docs/ALTERNATIVES.md`: the rule "any label"; two keys (runner names and labels); a failed run when no runner matches; labels on a pipeline step or an environment. Use the reasons of the issue.
- `README.md`: the migration step and an example.

## Tests

- Unit tests of `runnerMatches()`: R3, R4 (name as label), R5 (empty list), a runner with more labels than the repository.
- Pool tests (`apps/factory/src/runner/pool.test.ts` or the existing pool tests): `acquire()` with no matching runner does not throw, calls `onNoMatch(true)`, and stops on abort (R7). After `setLabels()` adds the missing label, the waiting `acquire()` returns a lease on that runner and calls `onNoMatch(false)` (R9). A lease stays after `setLabels()` removes the label (R12). A powered runner does not start for a run that it does not match.
- Agent step tests: a real agent with a matching `simulated` runner and a non-matching `docker` runner waits; with a matching `docker` runner it gets the `docker` runner (R6). The log line and `waitingFor` are written and cleared (R8).
- Settings tests: a reload that changes only `runners[].labels` has `runners` in `changed`, not in `restart`, and `next.runners` has the new labels (R10). A reload that changes `slots` or adds a runner has `runners` in `restart` (R11). A change of `repositories[].labels` applies with no restart.
- Config tests: the defaults `labels: []` for a runner and a repository (R1, R2).
- API tests: `RunnerDto.labels`, `RepositoryDto.labels`, `RepositoryDto.runners`, and an empty `runners` list for a repository with no labels (R13).
- Dashboard: `pnpm` type check and lint pass for the changed views.

## Out of scope

- Labels on a pipeline step or on an environment.
- A rule "any label".
- The add or the removal of a runner with no restart.
- A time limit for a run that waits with "No runners".
- A change of the GitHub issue label key `label` of a repository.
