## Summary

**Problem**
- The triage agent (the cheap step that gives each PR review remark a kind) can write a remark ID that the PR round does not have. The factory ignores this item and the log tells nothing.
- The operator then sees a remark with the kind "code" and the reason "The triage gave no kind", and cannot see that the agent wrote a wrong ID.

**Idea**
- The factory already compares the triage file with the list of reviews and threads of the round. We also collect the items of the file that match nothing in this list.
- If there are such items, the factory writes one warning line in the run log with their IDs. The route and the saved kinds stay the same.

**What the agent will do**
1. Add a check in `apps/factory/src/temporal/step-result.ts` (the save of the triage result) that finds the unknown IDs and writes one warning line.
2. Add a test in `apps/factory/test/triage.test.ts` with a scripted triage agent that writes one unknown ID, so that the warning and the unchanged route are tested.
3. Add one line to "PR review triage" in `docs/DECISIONS.md`.

**Result**
- Before: a wrong ID in the triage file is silent. After: the run log has a warning "The triage file has IDs that are not in the review: 7, 9. The factory ignores them."

**No change**
- The route of the round, the saved kinds and reasons, the replies, the triage file format, the database, and the dashboard.

**Risks and assumptions**
- A review item is checked against the reviews of the round and a thread item against the threads of the round. A review ID in the thread list is unknown.
- A review with an empty text is a review of the round, so its ID is known, also if the agent did not need to classify it.

## Goal

Make a wrong remark ID in the triage file visible in the run log, with no change to the result of the triage.

## Current behavior

`saveTriage` in `apps/factory/src/temporal/step-result.ts` reads the reviews and the threads of the round from `store.prReviewInput`. For each review with a text and each thread, it looks for the item with the same ID in `triage.reviews` or `triage.threads`. If there is no item, the remark gets the kind `code` with the reason "The triage gave no kind. The factory selected \"code\"." The items of the triage file with an ID that is not in the round are not used, and no log line tells about them. The function writes one `info` line with the counts and the route.

## Required behavior

After the factory reads the round, it finds the unknown items:

- An item of `triage.reviews` is unknown when its ID is not the ID of a review of the round (`input.reviews`, all reviews, also a review with an empty text).
- An item of `triage.threads` is unknown when its ID is not the ID of a thread of the round (`input.comments`).

If there is one or more unknown item, the factory writes one log event with the level `warn` and this text:

`The triage file has IDs that are not in the review: 7, 9. The factory ignores them.`

The IDs are in the sequence of the file (first the reviews, then the threads), each ID one time, separated by ", ". If there is no unknown item, there is no warning. All other behavior stays the same.

## Requirements

- R1. A triage file with an item in `reviews` whose ID is not a review of the round gives one `warn` log event that contains this ID.
- R2. A triage file with an item in `threads` whose ID is not a thread of the round gives one `warn` log event that contains this ID.
- R3. When there are unknown IDs in both lists, the factory writes exactly one `warn` event. Its text is `The triage file has IDs that are not in the review: <IDs>. The factory ignores them.`, where `<IDs>` are the unknown IDs, reviews first, in the sequence of the file, with no duplicates, separated by ", ".
- R4. A triage file with no unknown ID gives no such `warn` event.
- R5. The route and the saved kinds, reasons, and replies are the same as for the same file with the unknown items removed.
- R6. `pnpm -r typecheck`, `pnpm -r test`, and `pnpm lint` pass.

## Design

In `saveTriage`, after `store.prReviewInput`:

1. Make a set of the review IDs (`input.reviews`) and a set of the thread IDs (`input.comments`).
2. Collect the IDs of `triage.reviews` that are not in the review set, then the IDs of `triage.threads` that are not in the thread set. Remove duplicates and keep the first sequence (for example with a `Set`).
3. If the list is not empty, call `emit('factory', { type: 'log', level: 'warn', text })` with the text of R3. Write it before the `info` line of the counts.

The rest of the function does not change. The check uses only data that the function already reads, so there is no new store call.

```mermaid
flowchart TD
  read["Read the reviews and threads of the round"] --> check{"Items with unknown IDs?"}
  check -- yes --> warn["One warn line with the IDs"]
  check -- no --> classify
  warn --> classify["Match the remarks, missing ones get code"]
  classify --> save["Save kinds and route, info line"]
```

Add one line to "PR review triage" in `docs/DECISIONS.md`: "An item of the triage file with an ID that is not in the round has no effect. The factory writes one warning with these IDs. Reason: a wrong ID makes the correct remark get `code`, and the person must see why."

## Tests

In `apps/factory/test/triage.test.ts`, in "the triage step":

- A scripted agent, given to `activityEnv` with the `agents` option. It runs the `SimulatedAgent` and adds to its `triage` result one review item with the ID 7 and one thread item with the ID 9 (IDs that `simulatedPrRound` does not use). Use the triage step of the default pipeline with `agent` set to the scripted agent. Use the round of `sim:prreview`.
- Check (R1, R2, R3): the events of the triage run (`e.events(runId)`) have exactly one event with `level: 'warn'` and the text `The triage file has IDs that are not in the review: 7, 9. The factory ignores them.`
- Check (R5): the route is `code` and the saved kinds are the same as in the test "classifies each remark ..." (review `test`, threads 101 `code` and 102 `no_change`).
- Check (R4): in the existing test with the simulated agent only, the events have no event with this text.

If the agent output must also go through the file parse (`out/triage.json`), the scripted agent writes the same items into the output file too.

## Out of scope

- A change of the triage file format or of `TriageFile` parse.
- A failure of the run for unknown IDs.
- Showing the warning on the dashboard or in the PR comment.
- A check of duplicate known IDs in the triage file.
