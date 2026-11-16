## Summary

**Problem**
- The dashboard code repeats the same logic in many views: the "busy and error" handling of a button action, the one-second clock, the comment card, and many CSS classes. A fix in one copy does not go to the other copies, so the pages already look and act a bit differently.
- Some small defects: the live log keeps all events with no limit, a failed load of the dashboard settings stays failed until the page reloads, and each page loads its data two times when it opens.

**Idea**
- We put each repeated piece in one shared place: small reusable helper functions for the action state and the clock, one comment card component, and one global style sheet for the shared CSS classes and the log colors. Each page then uses the shared piece, so the behavior and the look are the same everywhere.
- We add a small test setup to the dashboard. It checks the shared helpers and it also reads the dashboard sources and fails if a CSS class is defined in two page files again.

**What the agent will do**
1. Add helpers in `apps/dashboard/src/composables/` and `format.ts` for the action state, the clock, the work time, and the error text, and use them in all views and panels, so that the repeated code goes away.
2. Add one comment card component in `apps/dashboard/src/components/` for the spec review panel, and show the problem report with the existing Markdown component, so that each piece has one copy.
3. Move the shared CSS classes and the log colors to `apps/dashboard/src/style.css`, and rename the classes that have the same name but a different meaning.
4. Limit the live log to the last 5,000 events, retry the settings load after a failure, load the page data only one time on open, and give the lookup tables exact types.
5. Add unit tests with the test tool that the factory already uses, and record the decision in `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`.

**Result**
- A long run log: the page becomes slow → the page shows the last 5,000 events and the count of the hidden ones.
- A failed settings load: the workflow link stays missing until reload → the next update tries again; a page opens: two data loads → one.

**No change**
- The factory server, the API, the shared types, the workflow, the page layout, and the texts on the pages.

**Risks and assumptions**
- Small visual differences can occur where two copies of a CSS class were not exactly the same (for example, the small text becomes 12.5px on the reports page).
- The new tests do not render components in a browser. A person checks the pages by eye with the simulated agent.

## Goal

Remove the repeated code and CSS in `apps/dashboard/src`, fix the small defects that issue #43 lists, and add checks that keep the repeated patterns from coming back.

## Current behavior

- The busy / error / try-catch pattern is written in `BoardView.vue` (loader and `act`), `TaskView.vue` (`load` and `act`), `ProblemPanel.vue` (`resolve`), `SpecReview.vue` (`run`), `RepositoriesView.vue`, `RunnersView.vue`, and `ReportsView.vue`. `(e as Error).message` occurs 11 times, one of them in `MarkdownBlock.vue`.
- `BoardView.vue` and `TaskView.vue` each have their own one-second `now` timer and their own work time calculation (`runMs` plus the time of the active run).
- `SpecReview.vue` has two copies of the comment card markup (general comments and block comments). `addComment` and `addGeneralComment` are almost the same. `commentsOf(b.id)` filters all comments, and the template calls it 3 times for each block on each render.
- `ProblemPanel.vue` renders Markdown with its own `v-html="renderMarkdown(...)"` and its own `.md` CSS. `MarkdownBlock.vue` exists for this.
- Many classes are defined in the scoped CSS of two or more `.vue` files: for example `.small` (12.5px in 5 files, 13px in `ReportsView.vue`), `.segmented`, `.block`, `.block-head`, `.table-box`, `.num`, `.row`, `.small-btn`, `.head`, `.stat`, `.stats`, `.bad`, `.warn`. `.button` is only in the scoped CSS of `BoardView.vue`. `PrLinks.vue` gets the style only because its root element inherits the scope of the parent.
- `LogView.vue` uses hex colors for the log lines, not CSS variables.
- `LogView.vue` keeps `events` in a deep reactive `ref` with no limit. It emits a `finished` event that no parent listens to.
- `api.ts`: `uiConfig()` keeps the first promise forever, also a rejected one. `useChanges` calls the loader on mount, and the first `onopen` of the stream calls it again.
- The lookup tables `TONE` (`StateBadge.vue`), `stateTone` (`SpecReview.vue`), and `ACTION` (`ProblemPanel.vue`) are `Record<string, string>`. The compiler does not see a missing or a wrong key.
- The dashboard has no tests.

## Required behavior

The pages look and act as now, with these differences: the log has a limit, the settings load can try again, a page loads its data one time on open, and the small text has one size.

## Requirements

- R1. The text `(e as Error).message` does not occur in `apps/dashboard/src`. One function `errorText(e: unknown): string` in `format.ts` gives the message of an `Error`, else `String(e)`.
- R2. `apps/dashboard/src/composables/useAsyncAction.ts` exports `useAsyncAction()`. It returns `busy` (a boolean ref), `error` (a string-or-null ref), `run(fn)`, and `load(fn)`. `run` sets `busy` to true, clears `error`, awaits `fn`, sets `error` to `errorText(e)` if `fn` throws, sets `busy` to false at the end, and returns `true` only if `fn` did not throw. `load` does the same, but does not change `busy`.
- R3. All action handlers and loaders in `BoardView`, `TaskView`, `ProblemPanel`, `SpecReview`, `RepositoriesView`, `RunnersView`, and `ReportsView` use `useAsyncAction`. No other `.vue` file in `apps/dashboard/src` has a `try`/`catch` that sets an error ref. Exception: `MarkdownBlock.vue` keeps its own `catch`, because it must remove the Mermaid error element, but it uses `errorText`.
- R4. `apps/dashboard/src/composables/useNow.ts` exports `useNow()`. It returns a ref with `Date.now()` that changes each second while the component is mounted, and it stops the timer on unmount. `BoardView` and `TaskView` use it and have no own `setInterval`.
- R5. `format.ts` exports `taskWorkMs(t: { runMs: number; activeRunStartedAt: string | null }, now: number): number`. It returns `t.runMs` plus `now - Date.parse(t.activeRunStartedAt)` when a run is active. `BoardView` and `TaskView` use it and have no own copy of this calculation.
- R6. `apps/dashboard/src/components/SpecComment.vue` shows one comment: the author, the time, the body, the agent reply, the state badge, and the Remove and Resolve buttons with the same conditions as now. `SpecReview.vue` uses it for general comments and for block comments, and has no other copy of this markup.
- R7. `SpecReview.vue` has one function `addComment(blockId: string, draft: Ref<string>)`. An empty `blockId` adds a general comment. After a successful save it clears the draft, and for a block comment it closes the composer. `addGeneralComment` does not exist.
- R8. `SpecReview.vue` has a `computed` map from the block ID to the comments of the current version. The template reads this map and does not filter the comment list for each block.
- R9. `ProblemPanel.vue` renders the open report and the earlier reports with `<MarkdownBlock>`. It does not import `renderMarkdown` and has no `.md` CSS.
- R10. No CSS class name occurs in the selectors of the `<style>` blocks of two or more `.vue` files in `apps/dashboard/src`. Shared classes are in `style.css`. A class that has the same name but a different meaning in two files gets a new name in one of the files.
- R11. `.small` is defined one time, in `style.css`, with `font-size: 12.5px`. `.button` is in `style.css`, so `PrLinks.vue` does not depend on the scope of its parent.
- R12. `LogView.vue` has no hex color. The log colors are CSS variables in `style.css` (for example `--log-muted`, `--log-error`, `--log-warn`, `--log-ok`), with the current values. The log background is dark in both themes, so one set of values is enough.
- R13. `LogView.vue` keeps the events in a `shallowRef` and keeps only the last 5,000 events. When it drops events, it shows one line at the top of the log with the count of the hidden events. The check of duplicate sequence numbers works as now.
- R14. `LogView.vue` does not declare or emit a `finished` event.
- R15. When the settings request of `uiConfig()` fails, the next call of `uiConfig()` sends a new request. When it succeeds, the next calls do not send a request.
- R16. `useChanges` calls the loader one time when the component is mounted. The first open of the stream does not call it again. Each later open of the stream (a reconnect) calls it, as now.
- R17. `TONE` in `StateBadge.vue` is `Record<TaskState | RunState, string>`, and its live set contains only `TaskState | RunState` values. `stateTone` in `SpecReview.vue` (or in `SpecComment.vue`) is `Record<SpecCommentState, string>`. `ACTION` in `ProblemPanel.vue` is `Record<SpecProblemAction, string>`.
- R18. `pnpm -r typecheck`, `pnpm -r test`, `pnpm lint`, and `pnpm build` pass.

## Design

```mermaid
flowchart LR
  views["Views and panels"] --> action["useAsyncAction"]
  views --> now["useNow"]
  action --> fmt["format.ts: errorText, taskWorkMs"]
  spec["SpecReview.vue"] --> card["SpecComment.vue"]
  problem["ProblemPanel.vue"] --> md["MarkdownBlock.vue"]
  views --> css["style.css: shared classes and log tokens"]
```

Action state:

- Pages with one action at a time use `busy` directly in `:disabled`.
- `BoardView` disables only the buttons of one task. It keeps a local `actingId` ref for the task ID and uses `run` for the call. The buttons check `busy && actingId === t.id`, or only `actingId`, as now.
- Loaders use `load`, so a live reload does not disable the buttons.
- `SpecReview` and `ProblemPanel` emit `changed` only when `run` returns `true`.
- One `useAsyncAction()` instance for each component is enough. A component can have one for the loader and one for the actions if they must show different errors. Today each component shows one error, so one instance is the default.

Comment card:

- `SpecComment.vue` props: `comment: SpecCommentDto`, `canRemove: boolean`, `canResolve: boolean`, `busy: boolean`. Emits: `remove`, `resolve`. The parent computes `canRemove` (`state === 'open' && reviewing`) and `canResolve` (`state === 'answered' && inReview`). The root element keeps `id="comment-<id>"`, so links from the issue still scroll to the comment.
- The CSS of the comment card moves to `SpecComment.vue`.

Log limit:

- On each new event: push it to the array, and if the length is more than 5,000, remove the oldest events with `splice` and add their count to a `hidden` counter. Then call `triggerRef`. A new run (a new `runId`) resets the array and the counter.
- The constant is `MAX_LOG_EVENTS = 5000`. A pure function, for example `appendEvent(list, ev, max)` that returns the count of dropped events, can live in a `.ts` file, so a unit test can check it without a browser.

Settings cache:

```ts
let configPromise: Promise<UiConfigDto> | null = null;
export const uiConfig = () =>
  (configPromise ??= api.config().catch((e) => {
    configPromise = null;
    throw e;
  }));
```

Stream reload: `useChanges` keeps a flag. The first `onopen` only sets the flag. Later `onopen` calls schedule the reload.

CSS:

- Move to `style.css` each class that has the same rules in two or more files: `.segmented` (with its `button.on`), `.filters`, `.presets`, `.block`, `.block-head`, `.table-box`, `.num`, `.row`, `.small-btn`, `.small`, `.button`, the textarea styles, and the others that the R10 test finds.
- `.block` in `SpecReview.vue` (a spec block) is not the same as `.block` in `BoardView` and `ReportsView` (a page section). Rename the spec class, for example to `.spec-block`. Do the same for each other name with a different meaning, for example the log line modifiers `.bad`, `.warn`, `.failed` in `LogView.vue`.
- Keep the scoped CSS for classes that only one file uses.

Tests:

- Add `vitest` (the version that `apps/factory` uses) to the dev dependencies of `apps/dashboard`, a `test` script `vitest run`, and the test files in `apps/dashboard/test/`. The environment is `node`. The tests import only `.ts` modules, and they read the `.vue` files as text. No new test library is necessary.
- If `vue-tsc` or the editor needs it, add a small `tsconfig` for the test folder. Do not change the type check of `src`.

Documents:

- `docs/DECISIONS.md`: the dashboard has unit tests with Vitest for its `.ts` modules and a source check for repeated CSS classes and the old error pattern. Shared CSS classes go to `style.css`. Date: 2026-11-16.
- `docs/ALTERNATIVES.md`: component tests with `@vue/test-utils` and a DOM library. Not selected: more dependencies for the small logic in the components. The logic that needs a test moves to `.ts` files.

## Tests

In `apps/dashboard/test/`:

- `format.test.ts`: `errorText` with an `Error`, a string, and an object (R1). `taskWorkMs` with no active run, and with an active run and a fixed `now` (R5).
- `api.test.ts`: with a fake `fetch`, the first `uiConfig()` rejects, the second sends a new request and resolves, the third sends no request (R15).
- `useAsyncAction.test.ts`: `run` sets `busy` during the call, sets `error` and returns `false` on a throw, clears `error` and returns `true` on success. `load` does not change `busy` (R2). The composable uses only `ref`, so it runs in `node` without a component.
- `log.test.ts`: the append function keeps the last 5,000 events, returns the count of dropped events, and ignores an event with an old sequence number (R13).
- `sources.test.ts`: reads all `.vue` and `.ts` files in `apps/dashboard/src`.
  - No file contains `(e as Error).message` (R1).
  - No class name occurs in the `<style>` selectors of two or more `.vue` files (R10). The test lists the class names and the files in the failure message.
  - `LogView.vue` has no `#` hex color in its `<style>` block (R12).
- R3: code review. R4, R6 to R9, R11, R14, R16, R17: the type check and a manual check with the simulated agent: open the board and a task page, add a block comment and a general comment, remove and resolve a comment, open a task with a problem report, watch a live log, and check in the browser network panel that one task request goes out when a page opens.

## Out of scope

- A new look of the pages, a CSS framework, or CSS modules.
- Component tests in a browser or with a DOM library.
- Changes of the factory server, the API, or `packages/shared`.
- Other refactors of the views that the issue does not list.
