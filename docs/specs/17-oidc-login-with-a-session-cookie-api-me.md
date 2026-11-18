## Summary

**Problem**
- When the operator lists company login providers in the factory settings, nothing asks for a login. Each person who can open the dashboard can call each API route.

**Idea**
- The factory backend does the standard OpenID Connect login with each listed provider. After the login, the browser keeps only an encrypted session cookie. The factory makes this cookie with a key from an environment variable. It needs no session table.
- A check that runs before each API request refuses a request with no session (401). It also refuses a change request that comes from a foreign site (403). The health check and the login routes stay open. With no providers, nothing changes.

**What the agent will do**
1. Add a new file `apps/factory/src/http/auth.ts` with the login, callback, logout, provider list, and "who am I" routes, the request check, and a helper that returns the current user. Later stories use this helper.
2. Read and check the provider settings at the start in this file, so that a wrong issuer stops the factory with an error that names the provider.
3. Read the session key in `apps/factory/src/config.ts`, and refuse a start with providers and no valid key.
4. Add the type of the "who am I" reply to `packages/shared`, and connect the file in `apps/factory/src/http/server.ts`.
5. Add tests with a local fake login provider. Document the setup of Keycloak and Auth0 and the session key in `README.md`, `compose.yaml`, and the decision documents.

**Result**
- Before: with providers in the settings, each API route is open to all. After: a person must log in through a provider. A request with no session gets 401, and the reply of "who am I" tells the rights of the person.
- Before → after with no providers: no difference.

**No change**
- The rights of each API route and the filtered task lists (story "route-access"). The names of the approver and of the comment author (story "audit-user"). The login page and the buttons of the dashboard (story "dashboard-login").

**Risks and assumptions**
- The session lives in the cookie. A user with very many roles can make the cookie too large (about 4 KB). Then the login fails with a clear error.
- A session is valid for 12 hours. Then the person logs in again.
- One try of the provider check at the start, with no retry: a provider that is down at the start stops the factory.
- The new session key variable is required only when providers are set.

## Goal

A person logs in through one of the providers of `authProviders` in `factory.yaml`. In the `oidc` mode, each API route except `/api/health` and `/api/auth/*` needs a session. The story `route-access` adds the rights per route. This story gives the user of the session to the routes through `requestUser(req)`.

## Current behavior

- `apps/factory/src/config.ts` (story `access-config`, merged) reads `publicUrl`, `authProviders`, `admins`, and `access` of each repository. It refuses two providers with the same `id` and a provider whose `clientSecretEnv` is not set.
- `apps/factory/src/http/access.ts` has `User`, `NONE_USER`, `authMode()`, `rolesFrom()`, and `can()`. No route uses them.
- `buildHttpApp()` in `apps/factory/src/http/server.ts` has no session, no login routes, and no request check. All routes are open in each mode.
- The factory does not contact the issuers.

## Required behavior

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as Factory
  participant P as OIDC provider
  B->>F: GET /api/auth/login/kc?returnTo=/tasks/7
  F->>F: save verifier, state, nonce, returnTo in the session
  F-->>B: 302 to the authorization endpoint (PKCE S256, state, nonce)
  B->>P: log in
  P-->>B: 302 to publicUrl/api/auth/callback/kc?code&state
  B->>F: GET /api/auth/callback/kc
  F->>P: token request with the code and the verifier
  F->>P: userinfo request
  F->>F: roles = ID token roles + userinfo roles, save the user
  F-->>B: 302 to /tasks/7, new session cookie
  B->>F: GET /api/me (cookie)
  F-->>B: 200 mode, user, admin, repos
```

## Requirements

Start and configuration:

- R1. When `authProviders` is not empty, `loadConfig()` reads `FACTORY_SESSION_KEY`. The value is 64 hexadecimal characters (32 bytes). If the variable is not set or is not correct, the start stops with an error that names `FACTORY_SESSION_KEY` and tells how to make a key (`openssl rand -hex 32`). In the `none` mode, the variable is not read. The variable name goes to `secretEnvNames`, so the log hides its value.
- R2. In the `oidc` mode, `buildHttpApp()` does the issuer discovery (`/.well-known/openid-configuration`) for each provider before it registers the routes. If one discovery fails, `buildHttpApp()` rejects with an error that contains the provider `id` and the `issuer`, for example `Cannot read the OIDC configuration of the provider "kc" (https://kc.example.com/realms/factory): <cause>`. `main.ts` then stops, as for other start errors.
- R3. An issuer with `http:` is accepted (local Keycloak and the tests). An issuer with `https:` uses the normal TLS checks.

Routes (all in `apps/factory/src/http/auth.ts`):

- R4. `GET /api/auth/providers` returns `[{id, name}]` in the sequence of `factory.yaml`. In the `none` mode it returns `[]`.
- R5. `GET /api/auth/login/:id` with an unknown `id` gives `404`. Else it makes a new PKCE verifier, `state`, and `nonce`, saves them with the provider `id` and `returnTo` in the session, and redirects (`302`) to the authorization endpoint with `response_type=code`, `scope=openid profile email`, `code_challenge_method=S256`, `code_challenge`, `state`, `nonce`, and `redirect_uri = publicUrl + /api/auth/callback/:id`. The redirect URI uses `publicUrl`, not the `Host` header.
- R6. `returnTo` is kept only when it starts with `/`, does not start with `//`, and contains no `\`. Else, or when it is not given, the factory uses `/`.
- R7. `GET /api/auth/callback/:id` exchanges the code with the saved verifier and checks `state` and `nonce`. If the session has no saved login, or the provider `id` of the saved login is not `:id`, or the provider sent `error`, or the check or the exchange fails, the reply is `400` with `{error}` that tells to log in again. The saved login data is removed in each case.
- R8. After a good exchange, the factory reads the userinfo reply when the provider has a userinfo endpoint. The roles are the join, with no duplicates, of `rolesFrom(ID token claims)` and `rolesFrom(userinfo)` with the `rolesClaims` of the provider. A failed userinfo request gives `502` with `{error}`, and no session.
- R9. The session user is `{providerId, sub, name, email, roles}`. `sub` comes from the ID token. `name` is the first non-empty value of `name`, `preferred_username`, `email`, and `sub` (ID token first, then userinfo). `email` is the `email` claim or `null`. The reply is `302` to the saved `returnTo`.
- R10. `POST /api/auth/logout` clears the session and gives `204`. It works with no session.
- R11. `GET /api/me` returns `MeDto` from `packages/shared/src/api.ts`:
  `{ mode: 'none' | 'oidc', user: {providerId, name, email} | null, admin: boolean, repos: Record<string, 'viewer' | 'approver'> }`.
  - In the `oidc` mode: `user` is the session user. `admin` is `can(user, 'admin', null, config)`. `repos` has each repository of `config.repositories` where `can(..., 'approve', repo)` gives `approver`, else `can(..., 'view', repo)` gives `viewer`. A repository with no right is not in `repos`.
  - In the `none` mode: `user` is `null`, `admin` is `true`, and each repository is `approver`.

Session cookie:

- R12. The cookie name is `factory_session`, with `Path=/`, `HttpOnly`, `SameSite=Lax`, and `Secure` only when `publicUrl` starts with `https:`. The content is encrypted with `FACTORY_SESSION_KEY`. A cookie that the factory cannot decrypt is the same as no session.
- R13. A session is valid for 12 hours from the login. After this time, it is the same as no session.
- R14. If the encrypted session is larger than 4000 bytes, the callback gives `400` with an error that tells that the user has too many roles. No cookie is set.

Request check (`oidc` mode only):

- R15. For each request with the method `POST` or `DELETE` to a path that starts with `/api/`, the `Origin` header must be equal to the origin of `publicUrl`. A different or missing `Origin` gives `403` with `{error}`. This check also applies to `/api/auth/logout`.
- R16. A request to a path that starts with `/api/`, except `/api/health` and the paths under `/api/auth/`, with no valid session user gives `401` with `{error}`. The check uses the path with no query string.
- R17. A path that does not start with `/api/` (the dashboard files and the single-page fallback) needs no session.
- R18. The check of R15 runs before the check of R16.

Helper and `none` mode:

- R19. `requestUser(req): User` is exported from `auth.ts`. It returns `NONE_USER` in the `none` mode and the session user in the `oidc` mode. With no session user in the `oidc` mode, it throws an error with `statusCode: 401`, so the error handler of `server.ts` sends `401`.
- R20. In the `none` mode, `buildHttpApp()` registers no session plugin and no request check, and does no discovery. `GET /api/auth/login/:id` and `GET /api/auth/callback/:id` give `404`. All current HTTP tests pass with no change.

## Design

Dependencies of `apps/factory`:
- `openid-client` (version 6). Use `discovery()`, `randomPKCECodeVerifier()`, `calculatePKCECodeChallenge()`, `randomState()`, `randomNonce()`, `buildAuthorizationUrl()`, `authorizationCodeGrant()`, and `fetchUserInfo()`. For an `http:` issuer, pass `execute: [allowInsecureRequests]` to `discovery()`. The client authentication is `client_secret_post` or the default `client_secret_basic` with the value of `clientSecretEnv`.
- `@fastify/secure-session`: the session is an encrypted cookie. Reason: the factory needs no session table, and a restart of the factory does not log out the users. Set `expiry` to 12 hours (R13).
- Dev dependency: `oauth2-mock-server`.

`apps/factory/src/config.ts`:
- `Config` gets `sessionKey: string | null` (the hexadecimal text). `null` in the `none` mode.

`apps/factory/src/http/auth.ts`:
- `export async function setupAuth(app, config): Promise<void>`. `buildHttpApp()` calls it directly after `Fastify()` and before the other routes. Do not register it as an encapsulated plugin, because the `onRequest` hook must apply to all routes.
- In the `oidc` mode it runs the discovery of all providers (R2), registers `@fastify/secure-session` with the key from `Buffer.from(config.sessionKey, 'hex')`, adds the `onRequest` hook (R15 to R18), and adds the routes.
- The session keeps two keys: `login` = `{providerId, verifier, state, nonce, returnTo}` during the login, and `user` = `User` after the login.
- The callback builds the current URL for `authorizationCodeGrant()` from `publicUrl` and `req.url`, because the factory can stand behind a proxy (see "HTTPS with a domain name on this host" in `README.md`).
- `export function requestUser(req): User` (R19).

`apps/factory/src/http/server.ts`:
- Call `await setupAuth(app, config)`. No other change to the routes. The comment `author: 'you'` and the rights per route stay for the other stories.

`packages/shared/src/api.ts`:
- Add `MeDto` (R11).

`compose.yaml`:
- Pass `FACTORY_SESSION_KEY: ${FACTORY_SESSION_KEY:-}` to the factory service.

Documents:
- `README.md`: a section "Login with OIDC providers": the `authProviders` example, the redirect URI to register (`<publicUrl>/api/auth/callback/<id>`), `FACTORY_SESSION_KEY` and how to make it, and that `publicUrl` must be the address that the browser uses.
  - Keycloak: a confidential client, realm roles and client roles in `rolesClaims` (`[realm_access, roles]` and `[resource_access, <client id>, roles]`). The mappers "realm roles" and "client roles" of the client scope `roles` need "Add to ID token" or "Add to userinfo", because by default Keycloak puts these claims only in the access token.
  - Auth0: a "Regular Web Application", RBAC roles, and a Post Login Action that adds `event.authorization.roles` as the claim `https://ai-factory/roles` to the ID token (`api.idToken.setCustomClaim`).
- `docs/DECISIONS.md`, "Access to repositories": the session is an encrypted cookie with `@fastify/secure-session`, the key in `FACTORY_SESSION_KEY`, valid for 12 hours; the `Origin` check on POST and DELETE; the discovery at the start stops the factory on a failure.
- `docs/ALTERNATIVES.md`, "Access to repositories": `@fastify/session` with a store. Not selected: the memory store loses all sessions at a restart, and a store in PostgreSQL needs a new table and a cleanup of old sessions.

## Tests

New file `apps/factory/test/auth.test.ts`. `oauth2-mock-server` runs on `localhost` with a random port. The tests use `app.inject()` and follow the redirects by hand: they call the authorization URL of the mock server, read the `code` and `state` from its redirect, and call the callback with the cookie. No test uses Keycloak, Auth0, or the internet.

- R4, R5: `/api/auth/providers` lists two providers. The login redirect has `code_challenge_method=S256`, a `code_challenge`, `state`, `nonce`, and the `redirect_uri` from `publicUrl`. Unknown provider gives `404`.
- R6: `returnTo=/tasks/7` is kept; `//evil.example`, `/\evil.example`, and `https://evil.example` give `/`.
- R7: a callback with a wrong `state`, a callback with no saved login, and a callback to the other provider give `400`.
- R8, R9: the roles come from the ID token (set with the event `beforeTokenSigning`). A second test has the roles only in the userinfo reply (event `beforeUserinfo`). A test has roles in both places and checks the join with no duplicates. The redirect goes to `returnTo`.
- Two providers in one config (two mock servers): a login through each gives a user with its `providerId`.
- R10, R11: `/api/me` after the login shows `mode: 'oidc'`, the user, `admin`, and `repos` with `viewer` and `approver` from the roles. After logout, `/api/me` gives `401`. In the `none` mode, `/api/me` gives `mode: 'none'`, `user: null`, `admin: true`, and all repositories as `approver`.
- R12: the `Set-Cookie` header has `HttpOnly`, `SameSite=Lax`, and `Secure` only for an `https:` `publicUrl`. A changed cookie gives `401`.
- R13: with fake timers, a session after 12 hours gives `401`.
- R14: a user with 1000 long roles gets `400` and no cookie.
- R15 to R18: with no session, `GET /api/tasks` gives `401`, `GET /api/health` gives `200`, `GET /api/auth/providers` gives `200`, and a dashboard path gives no `401`. A POST with a wrong `Origin` and a POST with no `Origin` give `403`. A POST with the correct `Origin` and a session reaches the route.
- R19: `requestUser()` returns `NONE_USER` in the `none` mode, the session user in the `oidc` mode, and throws `401` with no session.
- R2: `buildHttpApp()` with a provider at a closed port rejects with an error that contains the provider `id` and the issuer.
- R1: `apps/factory/test/config.test.ts`: providers with no `FACTORY_SESSION_KEY`, and with a short key, stop the load with an error that names the variable. No providers and no key load correctly. The variable is in `secretEnvNames`.
- R20: `apps/factory/test/http.test.ts` passes with no change.
- The type check, the lint, and all tests pass.

## Out of scope

- The rights of each route, the `404` for a task with no access, and the filtered lists (story `route-access`).
- The approver and the comment author from the session (story `audit-user`).
- The login page, the user in the header, the logout button, and the hidden buttons in the dashboard (story `dashboard-login`).
- Refresh tokens, a logout at the provider (RP-initiated logout), and a refresh of the roles before the session ends.
- A retry of the discovery at the start.
