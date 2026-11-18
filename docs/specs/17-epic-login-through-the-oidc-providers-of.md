## Summary

The dashboard and the API have no login: each person who opens the address sees all tasks and can approve each spec, and the factory records no person name.
The epic adds a login through the OIDC providers of `factory.yaml` (Keycloak, Auth0, at the same time), a session cookie, and rights by role per repository: viewer, approver, admin.
With no `authProviders`, the factory works as now (the `none` mode).

Order of the stories:
1. `access-config`: the configuration keys, the roles extraction, `can()`, and the design in `docs/DECISIONS.md`. No behavior change.
2. `oidc-login`: the login routes, the session, `/api/me`, `401` with no session, the `Origin` check, the README.
3. After `oidc-login`, three stories can run at the same time:
   - `route-access`: the rights on each API route, filtered lists, `404` for a hidden task.
   - `audit-user`: the name of the approver and of the comment author (migration, workflow signal, PR text).
   - `dashboard-login`: the login page, the user and logout in the header, buttons by rights.

```mermaid
graph TD
  access_config["access-config"]
  oidc_login["oidc-login"]
  route_access["route-access"]
  audit_user["audit-user"]
  dashboard_login["dashboard-login"]
  access_config --> oidc_login
  oidc_login --> route_access
  oidc_login --> audit_user
  oidc_login --> dashboard_login
```

## Story 1: `access-config`: Configuration of OIDC providers and repository roles, roles extraction, and can()

Depends on: nothing. Areas: `apps/factory/src/config.ts`, `apps/factory/src/http/access.ts`.

Goal: add the configuration and the pure access logic of the epic. No route and no login change in this story. The factory behaves as now.

Changes:
- `FileSchema` in `apps/factory/src/config.ts`: add `publicUrl` (URL), `authProviders` (list of `{id, name, issuer, clientId, clientSecretEnv, rolesClaims}`), `admins` (one role name or a list), and `access: {viewers, approvers}` on each item of `repositories` (each value: one role name or a list). `rolesClaims` items: a string (a top-level claim) or a list of strings (a path, for example `[resource_access, ai-factory, roles]`). Normalize all role values to lists in `Config`.
- No `authProviders` or an empty list: the `none` mode.
- Config errors at the start, with clear messages: two providers with the same `id`; the variable of `clientSecretEnv` is not set. The secret value stays in the environment only. (The issuer discovery check comes in the story `oidc-login`.)
- New file `apps/factory/src/http/access.ts`:
  - `rolesFrom(claims, rolesClaims)`: read the roles from each place, join them, no duplicates. A missing place gives no roles. A claim name with dots (`https://ai-factory/roles`) is one key. A value that is a string or a list of strings is accepted; other values are ignored.
  - A user type: `{ providerId, sub, name, email, roles }`, and the `none` user that has all rights.
  - `can(user, action, repo, config)` with the actions `view` and `approve` (and `admin` for factory-wide actions). An approver is also a viewer. An admin has all rights on all repositories. A user with no role has no rights. A role name gives the same rights from each provider.
- `docs/DECISIONS.md`: add the section "Access to repositories" (the design of the epic issue: OIDC providers, roles from `rolesClaims`, viewer/approver/admin, the user is the pair (provider id, `sub`), no join by email, 404 for a task with no access, a session cookie because `EventSource` cannot send a header, the caution: connect only the providers that the company controls). Update the "Identity" section to point to it.
- `docs/ALTERNATIVES.md`: add the section "Access to repositories" with the rejected options (provider SDKs, a bearer token in `localStorage`, a join of users by email, rights per user and not per role).
- Example `factory.yaml` in the docs or the example configuration: add the new keys as comments.

Acceptance criteria:

- `config.test.ts` tests the new keys, the list and the string forms of roles, a duplicate provider id, and a missing secret variable.
- Tests of `rolesFrom()`: a top-level claim, a path `resource_access.<client>.roles`, realm and client roles together, a claim name with dots, a missing place.
- Tests of `can()` for viewer, approver, admin, a role in the list form, a user with no role, and the `none` user.
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` have the section "Access to repositories".
- With no `authProviders`, the factory works as now. Type check, lint, and tests pass.

## Story 2: `oidc-login`: OIDC login with a session cookie, /api/me, and 401 for API requests with no session

Depends on: `access-config`. Areas: `apps/factory/src/http/auth.ts`.

Goal: a person logs in through one of the providers of `factory.yaml`. Each API route except `/api/health` needs a session when providers are set. The rights per route come in the story `route-access`.

Changes:
- Add `openid-client` (no SDK of a provider) and `@fastify/secure-session` (or `@fastify/session`) to `apps/factory`. Dev dependency: `oauth2-mock-server`.
- At the start, do the issuer discovery (`/.well-known/openid-configuration`) for each provider. A failure stops the factory with a clear error that names the provider.
- New file `apps/factory/src/http/auth.ts`, registered by `server.ts`:
  - `GET /api/auth/providers`: `[{id, name}]`.
  - `GET /api/auth/login/:id?returnTo=/path`: authorization code flow with PKCE, `state`, and `nonce`. Keep the verifier, the state, and `returnTo` in the session. Accept only a relative `returnTo` (starts with `/`, not `//`).
  - `GET /api/auth/callback/:id`: exchange the code, read the roles with `rolesFrom()` from the ID token claims and from the userinfo reply (join both), save `{providerId, sub, name, email, roles}` in the session, redirect to `returnTo` or `/`. The redirect URI is `publicUrl + /api/auth/callback/:id`.
  - `POST /api/auth/logout`: clear the session.
  - `GET /api/me`: `{ mode: 'none' | 'oidc', user: {providerId, name, email} | null, admin, repos: {[repo]: 'viewer' | 'approver'} }`, computed with `can()`. Put the DTO type in `packages/shared`.
- Cookie: `httpOnly`, `Secure` when `publicUrl` is HTTPS, `SameSite=Lax`. The session key comes from an environment variable (document it); do not write it in `factory.yaml`.
- An `onRequest` hook: in the `oidc` mode, each `/api/*` request except `/api/health` and `/api/auth/*` with no session gives `401`. Static dashboard files need no session.
- Check the `Origin` header on each POST and DELETE in the `oidc` mode: it must equal the origin of `publicUrl`, else `403`.
- Add a helper `requestUser(req)` that returns the session user, or the `none` user in the `none` mode. Later stories use it.
- In the `none` mode, nothing changes: no hook, `/api/me` returns `mode: 'none'` and all rights.
- `README.md`: how to set a provider. A Keycloak example with realm roles and client roles (`realm_access.roles` and `resource_access.<client id>.roles`); tell that the mappers "realm roles" and "client roles" of the client scope `roles` need "Add to ID token" or "Add to userinfo", because by default Keycloak puts these claims only in the access token. An Auth0 example (RBAC roles and an Action that adds `event.authorization.roles` as the claim `https://ai-factory/roles`). Tell the redirect URI to register.
- Update `docs/DECISIONS.md` if the implementation changes the design.

Acceptance criteria:

- Tests with `oauth2-mock-server` (no internet, no Keycloak): login redirect with PKCE, callback, session with given roles, `/api/me`, logout.
- A test with roles only in the userinfo reply, and a test with two providers in one config.
- A test: a request with no session gives `401`; `/api/health` gives `200`; a POST with a wrong `Origin` gives `403`.
- A test: the issuer discovery failure stops the start with a clear error.
- With no `authProviders`, all current HTTP tests pass with no change. Type check, lint, and tests pass.

## Story 3: `route-access`: Rights on each API route and lists filtered by the repositories of the user

Depends on: `oidc-login`. Areas: `apps/factory/src/http/server.ts`.

Goal: the server enforces the table of rights of the epic issue for each route.

Changes in `apps/factory/src/http/server.ts` (use `requestUser(req)` and `can()`):
- `GET /api/tasks`, `GET /api/reports/flow`, `GET /api/repositories`: each user; return only the tasks and the repositories where the user can `view`. The flow report counts only these tasks.
- `GET /api/tasks/:id`, `GET /api/tasks/:id/state`, `GET /api/runs/:runId/events`: viewer.
- `POST /api/tasks/:id/comments`, `POST .../comments/:commentId/resolve`, `POST /api/tasks/:id/spec/answers`: viewer.
- `DELETE /api/tasks/:id/comments/:commentId`: approver. The story `audit-user` adds the right of the comment author, because the store does not record the author user yet.
- `POST .../spec/approve`, `.../spec/request-changes`, `.../stop`, `.../retry`, `.../cancel`, `.../epic/action`, `.../problem/resolve`: approver.
- `GET /api/runners`, `GET /api/config`, `GET /api/stream`: each user with a session.
- `POST /api/repositories/recheck`: admin.
- A task in a repository where the user cannot `view` gives `404`, not `403`, so that the reply does not show that the task exists. A viewer who calls an approver route on a visible task gets `403`.
- An epic detail or story list must not show the tasks of a repository with no access.
- In the `none` mode, the user has all rights: no change.

Acceptance criteria:

- `http.test.ts` (or a new test file) tests each route of the table for: no session (401), no access (404 for a task route, filtered list for a list route), viewer, approver, admin.
- A viewer can comment and answer questions but gets `403` on approve, request changes, stop, retry, cancel, epic action, and problem resolve.
- Only an admin can call `POST /api/repositories/recheck`.
- With no `authProviders`, the current tests pass. Type check, lint, and tests pass.

## Story 4: `audit-user`: Record the user who approved a spec and the author of a comment

Depends on: `oidc-login`. Areas: `apps/factory/src/temporal/task.ts`, `apps/factory/src/temporal/pull-request.ts`.

Goal: the task, the PR, and the comments show the name of the person.

Changes:
- A new migration in `apps/factory/migrations/` adds to `tasks`: `approved_spec_user_provider`, `approved_spec_user_sub`, `approved_spec_user_name` (nullable). Keep `approved_spec_by` (the kind) as now. Optionally add `author_provider` and `author_sub` to `spec_comments` so that the author check of a comment delete works.
- `approveSpecSignal` (and the spec answers approval path in `server.ts`) carries an optional user `{providerId, sub, name}` from `requestUser(req)`. The workflow returns it with `{version, by: 'person'}`, and `setApprovedSpec` in `apps/factory/src/temporal/task.ts` and `epic.ts` saves it. The new signal field is optional, so running workflows stay compatible.
- `store.ts`: read and write the new columns; add `specApprovedByName` to the task DTO in `packages/shared`.
- The PR description (`apps/factory/src/temporal/pull-request.ts`) shows "Spec approved by <name>" when a name is known.
- Comments: `author` is the name of the session user, not `'you'`. In the `none` mode keep `'you'`.
- `DELETE /api/tasks/:id/comments/:commentId`: the author (same provider id and `sub`) or an approver can delete.
- Dashboard: the task page shows the name of the person who approved the spec.
- In the `none` mode, keep the current values (no name, `author: 'you'`).

Acceptance criteria:

- A migration test or a store test: the new columns are saved and read.
- A test: an approval by a session user saves the provider id, `sub`, and name; the PR body shows the name.
- A test: a comment from a session user has the user name in `author`; the author can delete the comment; another viewer gets `403`.
- In the `none` mode, the values are as before. Type check, lint, and tests pass.

## Story 5: `dashboard-login`: Dashboard: login page, user and logout in the header, and buttons by rights

Depends on: `oidc-login`. Areas: `apps/dashboard/src`.

Goal: the dashboard works in the `oidc` mode.

Changes in `apps/dashboard/src`:
- `api.ts`: on a `401` reply, go to the login. Read `GET /api/auth/providers`. With one provider, go directly to `/api/auth/login/:id?returnTo=<current path and query>`. With many providers, show a login page with one button for each provider. After the login, the backend returns to the page that the person requested first.
- Read `GET /api/me` once at the start (a composable). In the `none` mode, show no login and no logout, as now.
- The header (`App.vue`) shows the user name and a logout button (`POST /api/auth/logout`, then go to the login).
- Hide the buttons that `/api/me` does not permit: approve, request changes, stop, retry, cancel, epic actions, problem resolve for a viewer; recheck repositories for a non-admin; delete a comment for a person who is not the author and not an approver. The server still makes the decision.
- `EventSource` for `/api/stream` and the run events works with the cookie (same origin); on an error, check the session and go to the login when it is not valid.

Acceptance criteria:

- Dashboard type check and build pass; unit tests (if any) for the 401 redirect and the one-provider redirect pass.
- With one provider, a request with no session opens the provider login and then returns to the requested page.
- With two providers, the login page shows two buttons.
- A viewer does not see the approve button; an approver sees it.
- In the `none` mode, the dashboard works as now. Type check, lint, and tests pass.
