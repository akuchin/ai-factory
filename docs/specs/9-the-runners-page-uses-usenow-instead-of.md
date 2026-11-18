## Summary

**Problem**
- The Runners page of the dashboard has its own copy of the clock code. The Board and Task pages use a shared clock helper. The same timer code is in two places.

**Idea**
- The shared clock helper gets an optional tick interval. The default stays one second.
- The Runners page uses the shared helper with a ten-second tick and reloads the runners on each tick. The helper already starts the timer when the page opens and stops it when the page closes.

**What the agent will do**
1. Add an optional interval to the shared clock helper in `apps/dashboard/src/composables/useNow.ts`, with one second as the default, so that the Board and Task pages do not change.
2. Replace the local timer in `apps/dashboard/src/views/RunnersView.vue` with the shared helper at ten seconds, and reload the runners on each tick.
3. Add tests in `apps/dashboard/test/` for the helper interval and for the absence of a local timer on the Runners page.
4. Correct the line about the clock helper in `docs/DECISIONS.md`.

**Result**
- Timer code in two places → timer code in one place. The pages look and update as before.

**No change**
- The Board and Task pages, the API, the factory server, and the live update stream.

**Risks and assumptions**
- The tests run in Node with no browser, so the helper test replaces the page lifecycle hooks of Vue with test functions.
- The reload on each tick keeps the old behavior: an error of the reload shows in the error box of the page.

## Goal

Keep one implementation of the dashboard clock. The Runners page uses it with a 10-second interval.

## Current behavior

- `apps/dashboard/src/composables/useNow.ts`: `useNow()` returns a ref with `Date.now()`. It starts `setInterval` with 1000 ms in `onMounted` and calls `clearInterval` in `onBeforeUnmount`.
- `BoardView.vue` and `TaskView.vue` call `useNow()`.
- `RunnersView.vue` has its own `now` ref and its own timer. Each 10,000 ms, the timer sets `now` and calls `refresh()`. `onBeforeUnmount` stops the timer.

## Required behavior

- `useNow(intervalMs = 1000)`: the timer uses `intervalMs`. All other behavior stays the same.
- `RunnersView.vue` uses `const now = useNow(10000)` and `watch(now, () => void refresh())`. It has no local timer and no `onMounted` or `onBeforeUnmount`.
- The Runners page updates the "last seen" times and reloads the runners each 10 seconds, as before.

## Requirements

- R1. `useNow()` accepts an optional parameter `intervalMs: number`. Its default value is 1000.
- R2. `useNow(n)` starts one interval timer of `n` ms on mount. Each tick sets the returned ref to `Date.now()`.
- R3. `useNow()` stops its timer on unmount. After unmount, the returned ref does not change.
- R4. `BoardView.vue` and `TaskView.vue` still call `useNow()` with no argument (1-second update).
- R5. `RunnersView.vue` contains no `setInterval`, no `clearInterval`, no `onMounted`, and no `onBeforeUnmount`.
- R6. `RunnersView.vue` gets `now` from `useNow(10000)` and calls `refresh()` when `now` changes.
- R7. `RunnersView.vue` keeps the comment that tells why the page reloads regularly (the online state depends on the time of the last heartbeat). The comment is next to the `watch` call.
- R8. `docs/DECISIONS.md` tells that `useNow` is the dashboard clock with a 1-second default interval, not only "the one-second clock".
- R9. `pnpm --filter dashboard typecheck` (or the equivalent `vue-tsc` run) and the dashboard Vitest tests pass.

## Design

`useNow.ts`:

```ts
export function useNow(intervalMs = 1000) {
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;
  onMounted(() => {
    timer = setInterval(() => {
      now.value = Date.now();
    }, intervalMs);
  });
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer);
  });
  return now;
}
```

`RunnersView.vue` script:

```ts
import { ref, watch } from 'vue';
import { useNow } from '../composables/useNow';
...
const now = useNow(10000);
...
useChanges(['runners', 'tasks'], refresh);
// The online state depends on the time of the last heartbeat, so reload it regularly.
watch(now, () => void refresh());
```

```mermaid
sequenceDiagram
  participant Page as RunnersView
  participant Clock as useNow(10000)
  participant API as api.runners()
  Page->>Clock: mount starts the timer
  loop each 10 s
    Clock->>Page: now = Date.now()
    Page->>API: refresh()
  end
  Page->>Clock: unmount stops the timer
```

The order of a tick changes a little: before, the timer set `now` and called `refresh()` in the same callback. Now `watch` calls `refresh()` in the pre-flush job after the change of `now`. The visible result is the same.

## Tests

- New file `apps/dashboard/test/useNow.test.ts` (environment `node`):
  - Mock `vue` with `vi.mock`: keep the real module, but replace `onMounted` and `onBeforeUnmount` with functions that keep the callbacks, so the test can call them.
  - Use `vi.useFakeTimers()`.
  - Test 1 (R1, R2): `useNow()`, call the mount callback, advance 999 ms: the value does not change; advance 1 ms more: the value is the new `Date.now()`.
  - Test 2 (R2): `useNow(10000)`, call the mount callback, advance 9999 ms: no change; advance 1 ms: the value changes.
  - Test 3 (R3): call the mount callback, then the unmount callback, advance 10 s: the value does not change, and `vi.getTimerCount()` is 0.
- `apps/dashboard/test/sources.test.ts`: add a test that reads `src/views/RunnersView.vue` and checks R5 (no `setInterval`, `clearInterval`, `onMounted`, `onBeforeUnmount`) and R6 (the text contains `useNow(10000)`).
- Run the dashboard type check and `vitest run` (R9).

## Out of scope

- Other timers of the dashboard and other pages.
- A change of the 10-second interval or of the 1-second interval.
- A change of `useChanges`, of the API, or of the factory server.
