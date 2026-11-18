## Summary

**Problem**
- When the operator sets company login providers, the backend refuses each request that has no session. But the dashboard does not know how to log in, so it shows only errors. A person with only the right to view still sees the approve, stop, and retry buttons, and gets an error when they click one.

**Idea**
- When the backend replies "log in first", the dashboard sends the browser to the login. With one provider, the dashboard goes directly to the provider. With more than one, it shows a small login page with one button for each provider. The backend then brings the person back to the page that they opened first.
- At the start, the dashboard asks the backend one time who the person is and what they can do on each repository. The dashboard shows only the buttons that the person can use. The backend still checks each action.

**What the agent will do**
1. Add the redirect to the login and a check of the session to `apps/dashboard/src/api.ts`, so that a request with no session or a live update with no session opens the login.
2. Add a login page and its route in `apps/dashboard/src/views/LoginView.vue` and `main.ts`, for the case with more than one provider.
3. Add a shared reader of the user and the rights in `apps/dashboard/src/composables/useMe.ts`.
4. Show the user name and a logout button in the header in `App.vue`.
5. Hide the action buttons by rights on the board, the task page, the spec review, the problem panel, the epic panel, and the repositories page.
6. Add unit tests in `apps/dashboard/test/` and a short note in `docs/DECISIONS.md`.

**Result**
- Before: with login on, the dashboard shows errors → after: the person logs in and comes back to the same page.
- Before: each person sees all action buttons → after: a viewer sees no approve, stop, or retry buttons; only an admin sees "Check again" on the repositories page.
- With no login set: no difference.

**No change**
- The backend login, the session, and the rights on the routes (earlier stories). The name of the approver and of the comment author (the parallel story "audit-user").

**Risks and assumptions**
- After the logout, the dashboard always shows the login page, also with one provider. Without this, the provider would log the person in again at once.
- The logout ends only the factory session, not the session at the provider.
- The "Remove" button of a comment shows for an approver, and for the person whose name is the author of the comment. Two persons can have the same name. The backend decides.
- The buttons stay hidden until the reply about the rights comes (a short time at the page load).

## Goal

The dashboard works in the `oidc` mode (login through the providers of `factory.yaml`). It also works in the `none` mode (no providers), as now.

## Current behavior

- `request()` in `apps/dashboard/src/api.ts` throws an `Error` with the server text for each reply that is not OK. A `401` reply shows as the text "Log in first." in the error area of the page.
- Nothing in the dashboard reads `GET /api/me` or `GET /api/auth/providers`.
- `App.vue` shows the brand and the navigation. It shows no user and no logout.
- The action buttons show for each person. The visibility depends only on the task state:
  - `views/BoardView.vue`: "Retry" and "Stop" on the inbox cards and the table rows.
  - `views/TaskView.vue`: "Stop", "Retry", "Cancel".
  - `components/SpecReview.vue`: "Approve vN", "Request changes", "Remove" on a comment (through `SpecComment.vue`, `canRemove`).
  - `components/ProblemPanel.vue`: "Change the spec", "Continue", and the other resolve actions.
  - `components/EpicPanel.vue`: "Restart", "Skip", "Retry sync", "Resolve by agent", "Replan".
  - `views/RepositoriesView.vue`: "Check again".
- `useChanges()` in `api.ts` and `components/LogView.vue` open an `EventSource` on `/api/stream` and `/api/runs/:runId/events`. The cookie goes with these requests, because they are on the same origin. When the server replies `401`, the browser closes the stream (`readyState` is `CLOSED`) and does not try again. The page then stops its live updates and shows no reason.
- The backend (`apps/factory/src/http/auth.ts`) already has:
  - `GET /api/auth/providers`: `[{ id, name }]`, open with no session. An empty list in the `none` mode.
  - `GET /api/auth/login/:id?returnTo=<path>`: redirects to the provider. The callback redirects to `returnTo`. `safeReturnTo()` accepts only a path that starts with one `/`.
  - `POST /api/auth/logout`: `204`. The `Origin` header must be the origin of `publicUrl`. A `fetch` from the dashboard sends it.
  - `GET /api/me`: `MeDto` (`packages/shared/src/api.ts`): `mode`, `user` (`null` in `none`), `admin`, `repos` (repository → `viewer` or `approver`). In `none` it gives `admin: true` and `approver` on each configured repository.
- The factory serves `index.html` for each unknown path, so a new dashboard route (`/login`) opens directly.

## Required behavior

```mermaid
flowchart TD
  A[API request or closed stream] --> B{reply 401?}
  B -- no --> C[page works]
  B -- yes --> D{current page is /login?}
  D -- yes --> E[stay, no redirect]
  D -- no --> F[GET /api/auth/providers]
  F --> G{count of providers}
  G -- one --> H[open /api/auth/login/id with returnTo]
  G -- more than one --> I[open /login with returnTo]
  I --> J[person clicks a provider button]
  J --> H
  H --> K[provider login, callback]
  K --> L[backend opens returnTo]
```

- A `401` reply opens the login, as the diagram shows. `returnTo` is the path and the query of the current page.
- The login page shows one button for each provider. Each button opens the provider login with the `returnTo` of the page.
- The header shows the user name and "Log out" in the `oidc` mode. "Log out" ends the session and opens the login page.
- The action buttons show only when `/api/me` gives the right. The backend still refuses an action with no right.

## Requirements

R1. When an API request through `request()` gets `401`, the dashboard opens the login (R2, R3). The call then throws an `Error`, so the caller does not continue. The dashboard does not show the error text in this case.

R2. With exactly one provider in `GET /api/auth/providers`, the login opens `/api/auth/login/<id>?returnTo=<path and query>` with a full page load (`location.assign`). `<id>` and `returnTo` are URL-encoded. Example: on `/tasks/12?tab=spec`, the target is `/api/auth/login/kc?returnTo=%2Ftasks%2F12%3Ftab%3Dspec`.

R3. With two or more providers, the login opens `/login?returnTo=<path and query>`.

R4. When the current path is `/login`, a `401` does not start a redirect. When many requests get `401` at the same time, the dashboard starts only one redirect.

R5. When `GET /api/auth/providers` fails or gives an empty list after a `401`, the dashboard does not redirect. The call throws an `Error` with the text "Log in first. The factory has no login provider." (or the text of the failure).

R6. The page `/login` shows the heading "Log in to AI Factory" and one link-button for each provider, with the provider `name`. A button opens `/api/auth/login/<id>?returnTo=<returnTo>`. The page takes `returnTo` from its query. The page uses `/` when the value does not start with exactly one `/`. With no provider, the page shows "The factory has no login. Open the board." with a link to `/`. The page sends no API request other than `GET /api/auth/providers`.

R7. When the query of `/login` has `loggedOut=1`, the page shows "You logged out." and does not redirect, also with one provider. With one provider and no `loggedOut`, the page opens the provider login at once (R2). Thus a direct link to `/login` works the same as a `401`.

R8. On the `/login` page, the header shows the brand only. It has no navigation, no user, and no logout. `App.vue` does not read `/api/config` on this page.

R9. A new composable `useMe()` reads `GET /api/me` once for the page load and shares the result with all components. A failed read is not kept: the next call tries again (the same rule as `uiConfig()`).

R10. Pure functions (no Vue) give the rights from a `MeDto | null`:
- `canApprove(me, repo)`: `true` when `me.mode` is `none`, or `me.repos[repo]` is `approver`.
- `isAdmin(me)`: `me.admin`.
- `canRemoveComment(me, repo, author)`: `canApprove(me, repo)`, or `me.mode` is `oidc` and `author` is equal to `me.user.name`.
- Each function gives `false` for `me === null` (the reply did not come yet).

R11. In the `oidc` mode, the header shows `me.user.name` (with `me.user.email` as the tooltip when it is not `null`) and a "Log out" button. "Log out" sends `POST /api/auth/logout`. Then it opens `/login?loggedOut=1` with a full page load. In the `none` mode, the header shows no user and no button, as now.

R12. With no approver right on the repository of the task (`canApprove` is `false`), these buttons do not show:
- the board (inbox cards and table rows): "Retry", "Stop";
- the task page: "Stop", "Retry", "Cancel";
- the spec review: "Approve vN", "Request changes";
- the problem panel: all resolve actions and the instruction field. The problem text still shows;
- the epic panel: "Restart", "Skip", "Retry sync", "Resolve by agent", "Replan".
The links "Review spec", "Decide", and "Open log" stay, because a viewer can read, comment, and answer.

R13. The "Remove" button of a spec comment shows only when the current rule of `SpecReview.vue` permits it and `canRemoveComment()` is `true`. The comment field, the "Add comment" buttons, the "Resolve" button of a comment, and the answers to the open questions stay as now for a viewer.

R14. The "Check again" button on the repositories page shows only when `isAdmin(me)` is `true`.

R15. When the `EventSource` of `useChanges()` or of `LogView.vue` gets an error and its `readyState` is `CLOSED`, the dashboard reads `GET /api/me` through `request()`. A `401` then opens the login (R1). With a valid session, the behavior stays as now. An error with `readyState` `CONNECTING` (the browser tries again) starts no check.

R16. In the `none` mode, the dashboard shows the same buttons and pages as now. No request opens the login.

R17. The dashboard type check (`vue-tsc`), the build, the lint (`biome check .`), and the tests pass.

## Design

### `apps/dashboard/src/auth.ts` (new, no Vue)

- `loginTarget(providers: { id: string; name: string }[], returnTo: string): string | null`: `null` for an empty list; the provider URL for one provider (R2); `/login?returnTo=…` for more (R3).
- `safePath(value: unknown): string`: the same rule as `safeReturnTo()` of the backend (starts with `/`, not `//`, no `\`), else `/`.
- `currentPath()`: `location.pathname + location.search`.
- `goToLogin(): Promise<void>`: a module flag `redirecting` makes the second call wait for the first and do nothing (R4). It returns at once on `/login`. It reads `GET /api/auth/providers` with a plain `fetch` (not `request()`, so that no loop is possible), then calls `location.assign(target)`. When the target is `null` or the read fails, it resets the flag and throws (R5).
- `canApprove`, `isAdmin`, `canRemoveComment` (R10). The functions are in this file, so that the unit tests need no Vue.

### `apps/dashboard/src/api.ts`

- In `request()`: when `res.status === 401`, `await goToLogin()` and then throw `new Error('Log in first.')`. Callers keep their current error handling. The page load ends before the error text is visible, because `location.assign` replaces the page.
- Add `providers()`, `me()`, and `logout()` to `api`. `logout()` uses `POST`, which accepts the empty `204` body (the `json().catch` gives `{}`).
- Add `checkSession(): Promise<void>` = `api.me()` with the error ignored (the `401` path already redirects).
- In `useChanges()`: `source.onerror = () => { if (source?.readyState === EventSource.CLOSED) void checkSession(); }`.

### `apps/dashboard/src/composables/useMe.ts` (new)

- Module-level `const me = ref<MeDto | null>(null)` and a cached promise (as `uiConfig()`).
- `useMe()` starts the read (once) and returns the read-only `me`. `App.vue` calls it, except on `/login`.

### `apps/dashboard/src/views/LoginView.vue` (new) and `main.ts`

- Route `{ path: '/login', component: LoginView, meta: { title: 'Log in', public: true } }`.
- The view reads `api.providers()`. Then R6 and R7. The provider buttons are `<a class="button primary">` links. Use the shared classes of `style.css`. Do not define a class that another `.vue` file defines (`test/sources.test.ts` checks this).

### `apps/dashboard/src/App.vue`

- `const route = useRoute()`. When `route.meta.public` is `true`, show the brand only (R8).
- Otherwise read `uiConfig()` as now and `useMe()`. In the `oidc` mode, show the user and "Log out" at the right end of the top bar (R11). "Log out": `await api.logout()`, then `location.assign('/login?loggedOut=1')`. A failure shows as the `title` of the button and is written with `errorText`.
- Because `App.vue` mounts before the router resolves the first route, read the user and the config in a `watch` on `route.meta.public` with `immediate: true`, or after `router.isReady()`. Thus the login page does not send `/api/config`.

### Buttons by rights

- Each component calls `useMe()` and computes `const approver = computed(() => canApprove(me.value, task.repo))`.
- `BoardView.vue`: add `approver` to the `v-if` / `v-else-if` of "Retry" and "Stop" for each `t.repo`. In the table, a row with no right falls to the next `v-else-if` (`PrLinks`).
- `TaskView.vue`: wrap the `.actions` buttons in `v-if="approver"`.
- `SpecReview.vue`: `v-if="approver"` on "Approve" and "Request changes". `:can-remove="c.state === 'open' && reviewing && canRemoveComment(me, task.repo, c.author)"` on each `SpecComment`.
- `ProblemPanel.vue`, `EpicPanel.vue`: `v-if="approver"` on the action blocks.
- `RepositoriesView.vue`: `v-if="isAdmin(me)"` on "Check again".

### `apps/dashboard/src/components/LogView.vue`

- In `source.onerror`: keep the current status logic. Add `if (source?.readyState === EventSource.CLOSED) void checkSession();` (R15).

### `docs/DECISIONS.md`

Add to "Access to repositories":
- On `401`, the dashboard opens the login: directly the provider with one provider, `/login` with more. `returnTo` is the current path and query.
- The dashboard hides the buttons that `/api/me` does not permit. The backend decides.
- After the logout, the dashboard shows `/login?loggedOut=1` and does not redirect, so that the provider does not log the person in again at once. The logout does not end the session at the provider.
- A closed `EventSource` starts a check of `/api/me`, because `EventSource` does not give the status of the reply.

## Tests

In `apps/dashboard/test/` (Vitest, environment `node`). Stub `fetch` and `location` with `vi.stubGlobal`, as in `test/api.test.ts`. Reset the module state with `vi.resetModules()` and a new import for each test.

- `auth.test.ts`:
  - `loginTarget`: one provider → the encoded provider URL of R2 (the example path); two providers → `/login?returnTo=…`; empty list → `null`; an id with special characters is encoded.
  - `safePath`: `/a?b=1` stays; `//evil.com`, `https://x`, `/\evil`, `undefined` → `/`.
  - `goToLogin`: with one provider, `location.assign` gets the provider URL; with two, `/login?returnTo=…`; on `/login`, no `fetch` and no `assign`; two calls at the same time → one `fetch` of the providers and one `assign`; an empty list → throws and no `assign`.
  - `canApprove`, `isAdmin`, `canRemoveComment`: `none` mode → `true`; `oidc` viewer → `false` for approve, `true` for the own comment, `false` for the comment of another name; approver → `true`; `null` → `false`; a repository not in `repos` → `false`.
- `api.test.ts` (add):
  - A `401` reply of `api.tasks()` with one provider → `location.assign` with the provider URL, and the call rejects.
  - A `500` reply → no call of `/api/auth/providers`, the call rejects with the text, as now.
- Manual check with the local test provider of the backend tests or a real one (not in CI): one provider → the provider login and back to `/tasks/<id>`; two providers → two buttons; a viewer does not see "Approve"; an approver sees it; the `none` mode → as now.
- Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and the dashboard build.

## Out of scope

- The backend login, the session, `/api/me`, and the rights on the routes (merged stories).
- The record of the approver and the comment author (story `audit-user`). The dashboard reads `author` as it is.
- The logout at the provider (OIDC "end session").
- A friendly page for a failed callback. The backend replies JSON there.
- Hiding the comment field and the answers for a viewer: a viewer has these rights.
- Hiding the tasks and the repositories that the person cannot see: the backend already filters the lists.
