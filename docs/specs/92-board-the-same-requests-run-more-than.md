## Summary

**Problem**
- When the board opens, it asks the server two times for the active tasks and three times for the finished tasks. On a large database each extra request costs up to 0.7 s.

**Idea**
- The board loads the active tasks, then the finished tasks one time. It remembers its last finished request and sends a new one only when the tab, repository, search, or page really changes.
- The server stops sending a "tasks changed" message when the change stream opens. Pages already load on open and reload after a reconnect, so this message only caused a duplicate load.

**What the agent will do**
1. Move the board load logic to a small module in `apps/dashboard/src/board.ts` and use it in `apps/dashboard/src/views/BoardView.vue`, so that no duplicate finished request goes out.
2. Split the change-stream helper in `apps/dashboard/src/api.ts` into a plain function and a thin Vue wrapper, so that tests can count its reloads.
3. Remove the first "tasks" message of the change stream in `apps/factory/src/http/routes/runs.ts`.
4. Add tests that count the requests, and record the rule in `docs/DECISIONS.md`.

**Result**
- Board open: 2 active + 3 finished requests → 1 + 1. Task, runners, and reports pages: two loads on open → one. A reconnect still reloads each page one time.

**No change**
- The API endpoints, their answers, the SQL queries, the page layout, and the reload after a real change.

**Risks and assumptions**
- A change between the first load and the stream connection shows only at the next change (the same as today for runners and repositories).
- Only the dashboard reads the change stream, so no other client needs the removed message.

## Goal

Each dashboard page sends one request for each endpoint when it opens, one set of requests for each change event, and one reload after a reconnect of the change stream.

## Current behavior

- `BoardView.vue` calls `useChanges(['tasks'], …)`. On mount, `useChanges` calls `onChange()`: it loads `live`, then calls `loadFinished()`.
- When `live` arrives, `liveRowsShown` changes, so `pageRows.value.finished.limit` changes (for example from 25 to 24). The `watch` on `[filter, repo, search, finished.offset, finished.limit]` then calls `load(loadFinished)` again. The `request` counter discards the first answer, but the server does the work of both.
- `GET /api/stream` sends `{ type: 'tasks' }` as its first message. `useChanges` receives it and schedules `onChange()` again after 150 ms. All pages that listen for `tasks` (board, task, runners, reports) load two times on open.
- `source.onopen` schedules a reload only after the first open (`opened` is true). This handles a reconnect.
- `docs/DECISIONS.md` ("Dashboard: shared helpers…") already says: "The first open of the stream does not load again, a reconnect does." The server message breaks this rule.
- The test "R12" in `apps/factory/test/http.test.ts` expects the first message `{"type":"tasks"}`.

## Required behavior

- The board sends one `GET /api/tasks/live` and one `GET /api/tasks/finished` on open.
- A user change of the tab, the repository, the search, or the page sends one `GET /api/tasks/finished` and no `GET /api/tasks/live`.
- One `tasks` change event sends one `GET /api/tasks/live` and one `GET /api/tasks/finished`.
- The stream does not send a message when it opens. A reconnect makes each open page reload one time.

## Requirements

- R1. `GET /api/stream` sends no data message before the first change from the change source. It still sends `retry:`, keep-alive comments, and each change.
- R2. The stream function of `useChanges` calls `onChange` one time when it starts. The first `open` event of the stream does not call `onChange`.
- R3. Each later `open` event (a reconnect) calls `onChange` one time after the 150 ms delay.
- R4. A stream message with a type in the list calls `onChange` one time after the 150 ms delay. A message with a type not in the list does not call it. Messages in the same 150 ms window give one call.
- R5. The stop of the stream function closes the stream and cancels a pending call.
- R6. The board loader, on a full reload, requests the live tasks one time, and then the finished tasks one time with the offset and the limit that come from the new live tasks.
- R7. The board loader, on a change of the finished query (tab, repository, search, offset, limit), requests the finished tasks only if the query is different from the last requested query. It requests no live tasks.
- R8. The board loader requests no finished tasks from a query change before the first live answer has arrived.
- R9. If two finished requests overlap, the board shows only the answer of the last request (the current behavior of the `request` counter).
- R10. `BoardView.vue` uses the board loader for mount, change events, and the `watch`. On open it sends one live and one finished request.
- R11. `docs/DECISIONS.md` records the rule: a page loads one time on mount; it reloads only after a change event or a reconnect; the stream sends no first message; the board sends a finished request only for a new query.

## Design

```mermaid
sequenceDiagram
  participant B as Board page
  participant S as Server
  B->>S: GET /api/tasks/live
  S-->>B: live tasks
  B->>S: GET /api/tasks/finished (offset, limit from live)
  B->>S: open /api/stream
  S-->>B: headers, retry (no data message)
  Note over B: first open: no reload
  S-->>B: data: tasks (a real change)
  B->>S: GET /api/tasks/live
  B->>S: GET /api/tasks/finished
```

Server (`apps/factory/src/http/routes/runs.ts`):
- Remove `stream.send({ type: 'tasks' })` from `GET /api/stream`. The subscription starts in the same tick as the headers, as now.

`useChanges` (`apps/dashboard/src/api.ts`):
- Add an exported function `changeStream(types, onChange, open)`. `open` returns an object with `onmessage`, `onopen`, `onerror`, `readyState`, and `close()` (the subset of `EventSource` that the code uses). The function returns `{ start, stop }`. `start` calls `onChange()` and opens the stream. The logic of `schedule`, `opened`, and `checkSession` stays as now.
- `useChanges` calls `start` in `onMounted` with `() => new EventSource('/api/stream')`, and `stop` in `onBeforeUnmount`. Its signature does not change, so `TaskView`, `RunnersView`, `RepositoriesView`, `ReportsView`, and `BoardView` do not change for this part.

Board loader (`apps/dashboard/src/board.ts`):
- Add `boardLoader({ liveTasks, finishedTasks, query, setLive, setFinished })`. `query()` returns the finished query (`group`, `repo`, `q`, `offset`, `limit`) from the current state, so the view keeps the calculation with `pageWindow` and the filter.
- The loader keeps `lastKey` (the JSON text of the last requested query), `liveLoaded`, and a request counter.
- `reload()`: `setLive(await liveTasks())`, set `liveLoaded`, then `requestFinished()`.
- `queryChanged()`: if `liveLoaded` is false or `key(query())` equals `lastKey`, do nothing. Otherwise `requestFinished()`.
- `requestFinished()`: set `lastKey`, increment the counter, call `finishedTasks(query())`, and call `setFinished` only for the last request.
- `reload()` calls `query()` after `setLive`, so the computed `pageRows` already uses the new live tasks. The `watch` then runs `queryChanged()`, finds the same key, and sends nothing.

`BoardView.vue`:
- Replace `loadFinished` and the `request` counter with the loader. `useChanges(['tasks'], () => load(loader.reload))`. The `watch` on the five values calls `load(loader.queryChanged)` when a value changes.

Docs:
- Extend the existing line in "Dashboard: shared helpers…" or add a short section "Dashboard: one load on open" (date 2026-11-23, issue #92) with R11.

## Tests

- `apps/dashboard/test/api.test.ts` (fake `EventSource` object, fake timers):
  - start → `onChange` called 1 time; first `onopen` and 200 ms → still 1 (R2).
  - second `onopen` and 200 ms → 2 (R3).
  - a `tasks` message → +1; a `runners` message with types `['tasks']` → +0; two messages in 150 ms → +1 (R4).
  - `stop` with a pending call → `close` called, no more calls (R5).
- `apps/dashboard/test/board.test.ts` (fake `liveTasks` and `finishedTasks` that count calls; `query` from a test state that uses `pageWindow`):
  - `reload()` then `queryChanged()` with the limit changed by the live rows → 1 live, 1 finished (R6, R7). This test fails with the current code path (a second finished request on mount).
  - change of the tab, the repository, the search, or the page, then `queryChanged()` → +1 finished, +0 live (R7).
  - `queryChanged()` before `reload()` resolves → 0 finished requests (R8).
  - two overlapping finished requests, the first answer arrives last → only the second answer is set (R9).
  - a second `reload()` (a change event) → +1 live, +1 finished.
- `apps/factory/test/http.test.ts`: change R12 to wait for the `retry:` text, then send `runners` and `repositories` through the listener, and expect only these two data messages (R1). The test fails if the first `tasks` message comes back.

## Out of scope

- A component mount test of `BoardView.vue` (the dashboard tests run in the `node` environment with no Vue test tools).
- Changes to the SQL queries, the speed of `listLiveTasks` and `countFinished`, and the reports and task pages beyond the removed duplicate load.
- The reconnect logic of the PostgreSQL change listener.
