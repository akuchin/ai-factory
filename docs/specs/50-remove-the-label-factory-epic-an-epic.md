## Summary

**Problem**
- To start a large task as an epic (a plan of many stories on one branch), a person must add a second label, `factory-epic`, and so must know the size of the task before the work starts.
- The factory already decides the size itself: each task with the label `factory` first gets a plan run that writes one story (a usual task) or more stories (an epic). The second label is now only an extra path and an extra GitHub request on each poll.

**Idea**
- Remove the second label. The label `factory` starts each task, and the plan run alone decides if the task becomes an epic.
- An old configuration that still sets the epic label fails at the start with a message that tells why the setting was removed, so that the operator does not lose the setting with no notice.
- Epics that run now continue: the epic workflow stays in the worker, and only the start of new epics from the label is removed.

**What the agent will do**
1. Change the poller in `apps/factory/src/poller.ts` to read only the issues with the label `factory` and to start the usual task workflow for each new issue.
2. Remove the epic label setting from the repository settings in `apps/factory/src/config.ts` and `apps/factory/factory.defaults.yaml`, and give a clear error when `factory.yaml` still sets it.
3. Update the tests in `apps/factory/test/config-defaults.test.ts` and `apps/factory/test/poller.test.ts`.
4. Update `README.md` and `docs/PIPELINE.md` (an epic comes only from the plan run), and record the removal in `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`.

**Result**
- Operator: two labels, a person selects the size → one label, the factory selects the size.
- Old `factory.yaml` with the epic label: the key was used → the factory stops at the start with a clear message.

**No change**
- The epic workflow, the epic page, the plan review, the story runs, and the type "epic" of a task.
- The automatic split setting and its default (on).

**Risks and assumptions**
- This changes the decision "the label `factory-epic` starts an epic" in `docs/DECISIONS.md`. The new decision replaces it.
- A running epic that has only the label `factory-epic` is shown as "label removed" after the change. The operator adds the label `factory` to the issue. There is no data migration.
- With the automatic split off, a repository has no epics. We accept this.

## Goal

The label `factory` is the only label that starts work. An epic comes only from the split run of the step `plan` (`epic.autoSplit`).

## Current behavior

- `Poller.pollRepo()` (`apps/factory/src/poller.ts`) sends two `listLabeledIssues()` requests for each repository: one with `repo.label`, one with `repo.epicLabel`. An issue with only `epicLabel` gets `kind: 'epic'` and starts `epicWorkflow`. An issue with the two labels is a task.
- `readLabelTime()` uses `repo.epicLabel` for a task with `kind === 'epic'`, else `repo.label`.
- `apps/factory/src/config.ts` has `epicLabel: z.string().min(1)` in the repository schema. `apps/factory/factory.defaults.yaml` sets `defaults.repository.epicLabel: factory-epic`.
- `README.md` (repository example, section "Epics"), `docs/PIPELINE.md` ("Epics"), and `docs/DECISIONS.md` ("Epics", "`epic.autoSplit`") tell that the label `factory-epic` starts an epic.
- `apps/factory/test/poller.test.ts` expects two requests for each repository (T1, T2). `apps/factory/test/config-defaults.test.ts` expects `epicLabel: 'factory-epic'`.

## Required behavior

- The poller sends one `listLabeledIssues()` request with `repo.label` for each repository on each poll.
- Each new issue becomes a task with `kind: 'task'`, and the poller starts `taskWorkflow` for it. The split run can change the kind to `epic` later, as now.
- `readLabelTime()` always uses `repo.label`.
- `syncLabelPresence()` gets the numbers of the issues with `repo.label` only.
- `epicLabel` in `factory.yaml` (in an item of `repositories` or in `defaults.repository`) stops the start of the factory with this text: "`epicLabel` was removed: the label `factory` starts each task, and `epic.autoSplit` makes an epic".
- `epicWorkflow` stays in `apps/factory/src/temporal/workflows.ts` and stays registered in the worker, so that running epics replay.

## Requirements

- R1. `pollRepo()` calls `listLabeledIssues()` one time for each repository on each poll, with `repo.label`.
- R2. For each new issue from this request, the poller calls `store.ensureTask()` with the kind `task` and starts `taskWorkflow`. The poller does not start `epicWorkflow`.
- R3. `readLabelTime()` gets `repo.label` for each task, also for a task with `kind === 'epic'`.
- R4. An issue that has only the label `factory-epic` does not become a task (the mock returns it only for the label `factory-epic`, and the poller never asks for this label).
- R5. The repository schema in `apps/factory/src/config.ts` has no `epicLabel`, and the `Config` type has no `epicLabel` with a string value.
- R6. `apps/factory/factory.defaults.yaml` has no `epicLabel` and no comment about it.
- R7. `loadConfig()` throws an error that contains "`epicLabel` was removed" when an item of `repositories` sets `epicLabel`, and also when `defaults.repository` sets it.
- R8. `epicWorkflow` is still exported from `apps/factory/src/temporal/workflows.ts`, and the worker still loads it.
- R9. `grep -rn "epicLabel\|factory-epic"` finds no match in `apps/`, `packages/`, `README.md`, and `docs/PIPELINE.md`, except the text of the error of R7 and its test.
- R10. `docs/DECISIONS.md` has a new decision in the section "Epics" with the date 2026-11-19 and the reason. The first epic decision has a status that tells that it was replaced. The Mermaid diagram starts with "label factory" → "split run". The problem text of "`epic.autoSplit`" does not tell that a person selects one of two labels.
- R11. `docs/ALTERNATIVES.md` has an entry "A separate label that starts an epic" with the reason why it was not kept.
- R12. `pnpm test` passes. The type check and the lint pass.

## Design

```mermaid
flowchart TD
    poll["poll of a repository"] --> list["one request: issues with label factory"]
    list --> ensure["ensureTask: kind task"]
    ensure --> start["start taskWorkflow"]
    start --> plan{"epic.autoSplit?"}
    plan -- "no" --> spec["usual task: spec, code, review, QA, PR"]
    plan -- "yes" --> split["plan run, mode split"]
    split -- "one story" --> spec
    split -- "more stories" --> epic["task becomes an epic, same workflow"]
```

### Poller (`apps/factory/src/poller.ts`)

- `const issues = await this.github.listLabeledIssues(repo);`. Remove the second request, the merge of the two lists, and the comment about the two labels.
- `ensureTask(repo.repo, issue, workflowId, 'task')`. Keep the `kind` parameter of `ensureTask()`: other callers (story tasks) use it.
- `readLabelTime(repo, issue.number, task)`.
- `this.temporal.workflow.start(taskWorkflow, ...)`. Remove `epicWorkflow` from the import. A task with `kind = 'epic'` that the split run made already has `workflowStarted`, so the poller does not start a workflow for it.

### Configuration (`apps/factory/src/config.ts`)

- Remove `epicLabel: z.string().min(1)` from the repository object.
- The repository object is strict, so a key `epicLabel` gives an `unrecognized_keys` issue. In the `error` callback of `FileSchema.safeParse()` in `loadConfig()`, return the text of R7 when `iss.code === 'unrecognized_keys'` and `iss.keys` contains `epicLabel`. Keep the text in one constant, for example in a small map of removed keys to their messages, so that the next removed key uses the same place. `defaults.repository` is merged into each repository before the parse, so the same check covers it.
- Write one comment at the check: the reason is that a strict schema with a generic "unrecognized key" message does not tell the operator what replaces the setting.

### Defaults (`apps/factory/factory.defaults.yaml`)

- Remove `epicLabel: factory-epic` and the comment above it from `defaults.repository`.

### Workflows and worker

- No change. `epicWorkflow` stays exported, so that the history of the epics that started before the change replays. `tasks.kind = 'epic'` stays.

### Documents

- `README.md`: remove the line `epicLabel: factory-epic` from the example of `repositories`. Section "Epics": the first sentence becomes "Add the label `factory` to the issue. The plan agent decides: one story gives a usual task, more stories give an epic." Remove the paragraph "With `epic.autoSplit: true` ... is enough". Add one sentence: an epic that started with the label `factory-epic` before the change shows that its label was removed; add the label `factory` to the issue.
- `docs/PIPELINE.md` ("Epics"): an epic starts from the split run of a task with the label `factory` (`epic.autoSplit`). With `epic.autoSplit: false`, the repository has no epics. Keep the table.
- `docs/DECISIONS.md`:
  - Section "Epics": change the status line to tell that the start by the label `factory-epic` was replaced on 2026-11-19 by the decision below. Change the decision sentence to "The split run of a task with the label `factory` starts an epic" and keep the old label only in the history text. Change the Mermaid node `label["label factory-epic"] --> split["splitter run: plan v1"]` to `label["label factory"] --> split["split run: plan v1"]`.
  - New decision, near "`epic.autoSplit`": "Decision: remove the label `factory-epic` and `epicLabel` (2026-11-19)." Reasons: a person must know the size of the task; the split run decides it; one less GitHub request for each repository on each poll; one rule less for an issue with two labels. Consequences: an old `factory.yaml` with `epicLabel` fails with a clear error; running epics continue; an epic with only the old label gets `label_present = false`, and the operator adds the label `factory`.
  - "`epic.autoSplit`": the problem text becomes "a person must know the size of the task before the work starts".
- `docs/ALTERNATIVES.md`, section "Epics": add "A separate label that starts an epic (`factory-epic`). Used until 2026-11-19. Not kept: the person must know the size of the task before the work starts, and the split run of the step `plan` decides it better."
- `docs/PIPELINE.md` must change in the same commit, because `factory.defaults.yaml` changes (rule of `CLAUDE.md`).

## Tests

- `apps/factory/test/config-defaults.test.ts`:
  - "needs only the values with no default": expect `{ label: 'factory', with: [] }` and `config.repositories[0]` has no property `epicLabel`.
  - "gives the defaults of the items from defaults of factory.yaml": expect `{ label: 'ai' }`.
  - New test: `epicLabel: factory-epic` in an item of `repositories` throws `/epicLabel. was removed/` (match the text of R7). The same for `defaults:\n  repository: { epicLabel: x }`. (R7)
- `apps/factory/test/poller.test.ts`:
  - T1 and T2: `listLabeledIssues` is called one time for each repository (2 after one poll of two repositories, 4 after two polls). Remove the comment about two labels. (R1)
  - New test: `listLabeledIssues` returns issue 5 for the label `factory` and issue 6 only for the label `factory-epic`. After `pollAll()`, `ensureTask` is called with issue 5 and the kind `task`, `workflow.start` is called with `taskWorkflow` for `task:o/a#5`, and nothing is called for issue 6. Every call of `listLabeledIssues` has the label `factory`. (R2, R4)
  - New test: for a task with `kind: 'epic'` and no `labeledAt`, `github.labeledAt` gets `repo.label`. (R3)
- Run `pnpm test`, the type check, and the lint. (R12)

## Out of scope

- A change of `epicWorkflow`, `runEpic`, the epic page, or the plan review.
- A data migration of tasks that have only the label `factory-epic`.
- A change of the default of `epic.autoSplit`.
- A change of `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`.
