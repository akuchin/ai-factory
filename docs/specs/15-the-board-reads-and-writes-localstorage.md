## Summary

**Problem**
- The board page of the dashboard reads and writes the browser storage in four places. Each place has its own error handler for a blocked storage (a private window, blocked site data). The code is repeated and longer than necessary.

**Idea**
- One small module gives two safe functions: one reads a stored value, one writes a value. Each function catches the browser error itself. A read gives "no value" when the storage fails, and a write does nothing.
- The board uses only these two functions. The board behavior does not change.

**What the agent will do**
1. Add `apps/dashboard/src/storage.ts` with the safe read and the safe write, and one comment that tells why an error is ignored.
2. Change `apps/dashboard/src/views/BoardView.vue` to use the two functions for the last view and for the open state of each epic, and remove its own storage helper and error handlers.
3. Add `apps/dashboard/test/storage.test.ts` for a normal storage and for a storage that fails.

**Result**
- Before: four copies of the same error handling in the board page → after: one place for it; the board keeps the view and the epic state after a reload, as before.

**No change**
- The function that decides if an epic is open (`apps/dashboard/src/epic.ts`) keeps its inputs and its own error handling.
- The storage keys and the stored values do not change. No other page or the server changes.

**Risks and assumptions**
- The tests run in Node with no browser storage, so they put a fake storage in place of the global one.
- No decision of `docs/DECISIONS.md` changes.

## Goal

Remove the repeated `try`/`catch` around `localStorage` in `BoardView.vue`. Keep the board behavior the same.

## Current behavior

`apps/dashboard/src/views/BoardView.vue` uses `localStorage` in four places, each with its own `try`/`catch`:

- `storedView()` reads `board.view` (`VIEW_KEY`). An error gives `'inbox'`.
- `setView()` writes `board.view`. An error is ignored ("The view then lives only in the URL").
- `storage()` returns `localStorage`, or `null` on an error. `isOpen()` gives it to `initialOpen()` in `apps/dashboard/src/epic.ts`.
- `toggleEpic()` writes `epicOpenKey(epic.id)` (`board.epic.<task ID>`) with `'open'` or `'closed'`. An error is ignored ("The choice then lives only in this page session").

`initialOpen(epic, all, storage: Pick<Storage, 'getItem'> | null)` has its own `try`/`catch` around `storage.getItem()`.

## Required behavior

- A new module `apps/dashboard/src/storage.ts` is the only code of the board that touches `localStorage`.
- The board keeps the selected view and the open state of each epic after a reload, as before.
- When `localStorage` is not available or throws, the board opens with the view from the URL or the Inbox view, and with the default epic state. No error shows and no error goes to the console.

## Requirements

- R1. `apps/dashboard/src/storage.ts` exports `readStored(key: string): string | null`. It returns `localStorage.getItem(key)`. It returns `null` when access to `localStorage` or `getItem` throws (this includes a missing `localStorage` global).
- R2. `storage.ts` exports `writeStored(key: string, value: string): void`. It calls `localStorage.setItem(key, value)`. It does not throw when access to `localStorage` or `setItem` throws.
- R3. `storage.ts` has one comment that tells why an error is ignored: the browser can block the storage (a private window, blocked site data), and the value then lives only in the URL or in the page session.
- R4. `BoardView.vue` contains no `localStorage` and no `try`/`catch` for storage. The function `storage()` is removed.
- R5. `storedView()` returns `'table'` when `readStored(VIEW_KEY)` is `'table'`, else `'inbox'`.
- R6. `setView()` calls `writeStored(VIEW_KEY, v)` and then `router.replace()` as before.
- R7. `toggleEpic()` calls `writeStored(epicOpenKey(epic.id), next ? 'open' : 'closed')`.
- R8. `isOpen()` calls `initialOpen(epic, all, { getItem: readStored })`. The signature and the body of `initialOpen()` do not change.
- R9. The storage keys (`board.view`, `board.epic.<task ID>`) and the values do not change.
- R10. The dashboard `typecheck` (`vue-tsc --noEmit`) and `test` (`vitest run`) scripts pass.

## Design

```mermaid
flowchart LR
  BV[BoardView.vue] -->|storedView, setView, toggleEpic| S[storage.ts]
  BV -->|"isOpen: { getItem: readStored }"| E[epic.ts initialOpen]
  E --> S
  S --> LS[(localStorage)]
```

`storage.ts`:

```ts
// The browser can block localStorage (a private window, blocked site data): then
// the access or the call throws. The value then lives only in the URL or in the page session.
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* See above. */
  }
}
```

The `catch` body of `writeStored` can be empty with no comment if Biome accepts it; do not repeat the reason. Remove the two old comments in `BoardView.vue` ("The view then lives only in the URL", "The choice then lives only in this page session"), because the reason moves to `storage.ts`. Keep the comment on `storedView()` about the URL, because it tells the priority.

`{ getItem: readStored }` fits `Pick<Storage, 'getItem'>`, because `getItem(key: string): string | null`. The `try`/`catch` in `initialOpen()` stays: other callers and the tests give a storage that can throw.

## Tests

New file `apps/dashboard/test/storage.test.ts` (Vitest, environment `node`, so there is no real `localStorage`). Use `vi.stubGlobal('localStorage', ...)` and `vi.unstubAllGlobals()` in `afterEach`, as `api.test.ts` does for `fetch`.

- T1 (R1, R2): with a fake storage based on a `Map`, `writeStored('k', 'v')` then `readStored('k')` gives `'v'`. `readStored('none')` gives `null`.
- T2 (R1): a storage whose `getItem` throws: `readStored('k')` gives `null` and does not throw.
- T3 (R2): a storage whose `setItem` throws: `writeStored('k', 'v')` does not throw.
- T4 (R1, R2): with no `localStorage` global (the plain Node environment), `readStored` gives `null` and `writeStored` does not throw.
- The tests of `initialOpen()` in `epic-groups.test.ts` stay and pass (R8).
- R4 to R7 and R9 are checked by review of the diff, and by `typecheck` (R10).

## Out of scope

- Changes to `initialOpen()` in `epic.ts` or to its tests.
- Other uses of browser storage in the dashboard (there are none now).
- A reactive storage composable, or a change of keys or stored values.
