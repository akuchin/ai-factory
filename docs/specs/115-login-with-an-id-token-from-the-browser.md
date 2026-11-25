## Summary

**Problem**
- When the login provider (for example, the Keycloak of a company) is only in a private network (a VPN), the factory server cannot reach it. Then the factory does not start.

**Idea**
- Add a second login method for a provider. In this method, only the browser of the person connects to the provider. The provider gives the browser a signed identity token (a short signed text with the name and the roles of the person).
- The factory checks the signature with a local copy of the public keys of the provider. The operator puts this copy in a file next to the configuration. The factory never connects to the provider, so the provider can stay in the VPN.

**What the agent will do**
1. Add the choice of the login method and two new settings (the address of the provider login page and the key file) to the provider settings in `apps/factory/src/config.ts`. Add the default method to `apps/factory/factory.defaults.yaml`, so that the current providers work as before.
2. Add the new method to `apps/factory/src/http/auth.ts`: the redirect to the provider, a small page that takes the token from the browser address, and a route that checks the token and starts the session. Add tests for it in `apps/factory/test/`.
3. Read and check the key file at the start of the factory, so that a bad file stops the factory with a clear message.
4. Tell the Keycloak setup in `README.md`, and record the decision and the rejected approaches in `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`.

**Result**
- Before: a provider in a VPN stops the start of the factory. After: the factory starts, and a person in the VPN logs in with this provider.
- Before: a provider changes its keys with no work for the operator. After (only for the new method): the operator updates the key file and restarts the factory.

**No change**
- The current login method, the login-free mode, the roles and the rights, the session cookie, and the check of the request origin.

**Risks and assumptions**
- The provider must put the roles in the identity token, because the factory cannot ask the provider for more data.
- After a failed login, the small page shows the reason and a link to the dashboard login. The key file path is relative to the folder of the configuration file.

## Goal

A provider that the factory host cannot reach can be a login provider. The factory starts and logs in users with no HTTP request to this provider.

## Current behavior

- `AuthProvider` in `apps/factory/src/config.ts` has `id`, `name`, `issuer`, `clientId`, `clientSecretEnv`, and `rolesClaims`. `clientSecretEnv` is required.
- `authErrors()` in `apps/factory/src/config-rules.ts` requires the variable of `clientSecretEnv` for each provider. `secretEnvNames()` adds `clientSecretEnv` of each provider.
- `setupAuth()` in `apps/factory/src/http/auth.ts` calls `discoverClients()`. It calls `oidc.discovery()` for each provider. A failure stops the start: `Cannot read the OIDC configuration of the provider "<id>" (<issuer>): <reason>`.
- `GET /api/auth/login/:id` redirects with `response_type=code` and PKCE. `GET /api/auth/callback/:id` calls `authorizationCodeGrant()` (a request to the `token_endpoint`) and `fetchUserInfo()` (a request to `userinfo_endpoint`).
- The session cookie has `SameSite=Lax`. `registerOriginHook()` gives `403` to a `POST` or `DELETE` under `/api/` with an `Origin` that is not `publicUrl`.

## Required behavior

- A provider has `flow`: `code` or `id-token`. The default is `code`, set in `apps/factory/factory.defaults.yaml`.
- A `code` provider works as now.
- An `id-token` provider has `authorizationEndpoint` and `jwksFile`, and has no `clientSecretEnv`. At the start, the factory reads the JWKS file (the JSON Web Key Set: the public keys of the provider). It makes no request to the provider.
- The login of an `id-token` provider is the OIDC implicit flow with `response_type=id_token` and `response_mode=fragment`. A small page on the callback route sends the token to the factory with a same-origin `POST`. The factory checks the token locally and makes the session from its claims.

```mermaid
sequenceDiagram
  participant B as Browser (in the VPN)
  participant F as Factory
  participant P as Provider (in the VPN)
  B->>F: GET /api/auth/login/kc
  F-->>B: 302 to authorizationEndpoint (state, nonce in the session)
  B->>P: login page
  P-->>B: 302 to /api/auth/callback/kc#id_token=...&state=...
  B->>F: GET /api/auth/callback/kc (no fragment)
  F-->>B: HTML page with a static script
  B->>F: POST /api/auth/token/kc {idToken, state} (same origin, with cookie)
  F->>F: check signature with the JWKS file, iss, aud, exp, nonce, state
  F-->>B: 200 {returnTo}
  B->>F: GET returnTo
```

## Requirements

Configuration:

- R1. `AuthProvider` has the key `flow` with the values `code` and `id-token`. The code has no default value for `flow`. `apps/factory/factory.defaults.yaml` has `defaults.authProvider.flow: code`, and the factory applies `defaults.authProvider` to each item of `authProviders`, the same as `defaults.repository` for the repositories.
- R2. A provider with `flow: code` has the same keys and the same rules as now. `authorizationEndpoint` and `jwksFile` are not permitted for it.
- R3. A provider with `flow: id-token` requires `authorizationEndpoint` (a URL) and `jwksFile` (a non-empty string). `clientSecretEnv` is not permitted. Each of these errors has a key that starts with `authProviders.<index>` and the error names the key (`authorizationEndpoint`, `jwksFile`, or `clientSecretEnv`).
- R4. `authErrors()` does not require an environment variable for an `id-token` provider. `secretEnvNames()` adds no name for an `id-token` provider.
- R5. `authProviders` stays in `RESTART_KEYS`.
- R6. A relative `jwksFile` is relative to the folder of the configuration file (`FACTORY_CONFIG`, or `factory.yaml` in the current folder). An absolute path is used as it is.

Start:

- R7. `setupAuth()` does not call `oidc.discovery()` for an `id-token` provider. It calls it for each `code` provider, as now.
- R8. At the start, the factory reads the JWKS file of each `id-token` provider. A missing file, a file that is not JSON, a JSON value with no `keys` array, or a set with no key for a signature (a key with `use` that is not `enc`) stops the start. The error message is `Cannot read the JWKS file of the provider "<id>" (<path>): <reason>`.
- R9. With an `id-token` provider and no network path to it, the factory starts, and `GET /api/auth/providers` lists the provider with its `id` and `name`.

Login:

- R10. `GET /api/auth/login/:id` for an `id-token` provider keeps `state`, `nonce`, and `returnTo` in the session, as now. It redirects to `authorizationEndpoint` with the query parameters `response_type=id_token`, `response_mode=fragment`, `scope=openid profile email`, `client_id`, `redirect_uri=<publicUrl>/api/auth/callback/<id>`, `state`, and `nonce`. It sends no PKCE parameters.
- R11. `GET /api/auth/callback/:id` for an `id-token` provider answers `200` with `Content-Type: text/html` and `Cache-Control: no-store`. The page is the same static text for each request: it contains no value from the request. Its script reads `id_token`, `state`, and `error` from `location.hash`, removes the fragment with `history.replaceState`, and sends `POST /api/auth/token/<id>` with the JSON body `{ "idToken": ..., "state": ... }`. On `200`, it goes to `returnTo` from the reply. On an error, it shows the reason from the reply and a link to `/`. The callback route does not remove the login values from the session.
- R12. `POST /api/auth/token/:id` with an unknown provider or a `code` provider gives `404`.
- R13. `POST /api/auth/token/:id` reads the login values from the session and removes them before the check. With no login values, or with login values of another provider, it gives `400`. A second `POST` of the same token gives `400`.
- R14. The factory checks the token with `jose` (`createLocalJWKSet` from the JWKS file and `jwtVerify`): the signature with a key of the file; `iss` is equal to `issuer`; `aud` contains `clientId`; when `aud` has more than one value, `azp` is equal to `clientId`; `exp` and `iat` with a clock tolerance of 60 seconds; `nonce` is equal to the session nonce; the `state` of the body is equal to the session state. A failure of each check gives `400` with `{ "error": "<short reason>" }`.
- R15. A token with a `kid` that is not in the JWKS file gives `400` with the reason `The key of the token is not in the JWKS file of the provider. Update the file.`
- R16. After a correct check, the session user is `{ providerId, sub, name, email, roles }` from the claims of the ID token, with the same rules as the code flow: `name` is `name`, `preferred_username`, `email`, or `sub`; roles come from `rolesClaims`. The factory makes no `userinfo` request. The cookie size limit of the code flow applies. The reply is `200` with `{ "returnTo": <returnTo of the session> }`.
- R17. `GET /api/me` after an `id-token` login shows the user and the same rights that the code flow gives for the same roles.
- R18. In the `id-token` flow (start, login, callback, token), the factory makes no HTTP request.
- R19. `registerOriginHook()` does not change. The `POST` of R11 passes it because the page is on `publicUrl`.

Other:

- R20. `apps/factory/package.json` has `jose` as a direct dependency (the version that `openid-client` uses now, 6.x).
- R21. The commented `authProviders` example in `apps/factory/factory.defaults.yaml` has an `id-token` provider. The test that loads the commented examples passes.
- R22. A `code` provider and the `none` mode work as before. All current tests pass.
- R23. `README.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md` tell the new flow (see Design).

## Design

### Configuration (`apps/factory/src/config.ts`, `apps/factory/src/config-rules.ts`)

- Replace `AuthProvider` with `z.discriminatedUnion('flow', [CodeProvider, IdTokenProvider])`. Both are `.strict()` objects with the common keys `id`, `name`, `issuer`, `clientId`, `rolesClaims`. `CodeProvider` adds `flow: z.literal('code')` and `clientSecretEnv`. `IdTokenProvider` adds `flow: z.literal('id-token')`, `authorizationEndpoint: z.string().url()`, and `jwksFile: z.string().min(1)`. If the `unrecognized_keys` issue of zod does not name the key in the message, add a check in `authErrors()` that gives the key `authProviders.<i>.clientSecretEnv`.
- Add `authProvider: z.record(z.string(), z.unknown())` to `ItemDefaults`. In `withItemDefaults()`, merge `defaults.authProvider` into each item of `authProviders`, as for `runners`.
- Add `authProvider: { flow: code }` to `defaults` in `apps/factory/factory.defaults.yaml`, with a comment line that tells the two values.
- In `authErrors()` and `secretEnvNames()`, use `clientSecretEnv` only for `flow === 'code'`.
- Export a function `configFilePath(env)` from `config.ts` that gives `resolve(env.FACTORY_CONFIG ?? 'factory.yaml')`. `loadConfig()` uses it. `setupAuth()` resolves `jwksFile` against `dirname(configFilePath(process.env))`.

### Login (`apps/factory/src/http/auth.ts`)

- Replace `Clients` with a map from the provider id to a login target: `{ flow: 'code'; provider; client: oidc.Configuration }` or `{ flow: 'id-token'; provider; jwks: ReturnType<typeof createLocalJWKSet> }`.
- `prepareProviders()` (in place of `discoverClients()`) calls `oidc.discovery()` for a `code` provider, and reads, parses, and checks the JWKS file for an `id-token` provider (R8).
- In `SessionData.login`, `verifier` stays; it is an empty string for an `id-token` login.
- `registerLogin()` builds the URL of R10 with `URL` and `URLSearchParams` for an `id-token` target.
- `registerCallback()` sends the static page of R11 for an `id-token` target. Keep the page text in a constant in `auth.ts`. The script uses `fetch` with `method: 'POST'`, `credentials: 'same-origin'`, and `Content-Type: application/json`.
- Add `registerToken()` for `POST /api/auth/token/:id` (R12 to R16). Map the `jose` errors to reasons: `JWKSNoMatchingKey` gives the reason of R15; `JWTExpired`, `JWTClaimValidationFailed`, and `JWSSignatureVerificationFailed` give short reasons; other errors give `RELOGIN`.
- Move the code that makes `User` from the claims and sets the session (name rule, roles, cookie size) to one function. The callback of the code flow and `registerToken()` use it.

### Documents

- `README.md`, "Login with OIDC providers": a subsection "Keycloak in a private network (`flow: id-token`)": the example of the issue; turn on "Implicit flow" in the client; "Client authentication" is not necessary; the roles must be in the ID token (mapper `client roles` with "Add to ID token", or a "User Client Role" mapper in the dedicated scope); the redirect URI `<publicUrl>/api/auth/callback/<id>`; make the file with `curl <issuer>/protocol/openid-connect/certs > config/<file>.json` from a machine in the VPN; after a key change of the provider, update the file and restart the factory. Change the line "The factory reads the settings of each provider at the start" so that it tells that this applies to `flow: code`.
- `docs/DECISIONS.md`, "Access to repositories": the `flow` key, the `id-token` flow and its reason (a provider that the factory host cannot reach), the fragment and the same-origin POST (because of `SameSite=Lax` and the Origin check), the JWKS file and the key rotation by hand, no `userinfo` in this flow.
- `docs/ALTERNATIVES.md`: `response_mode=form_post` (the `SameSite=Lax` cookie is not sent, and the Origin check refuses the POST); the code flow in the browser with a public client and PKCE (needs CORS on the provider and more code in the dashboard); an SSH tunnel through a laptop (a hole in the private network, stops when the laptop sleeps); a network path from the server to the VPN (needs the network administrators); a JWKS that the browser sends (the server cannot trust it).

## Tests

`apps/factory/test/auth.test.ts`, a new `describe('id-token flow')`. Make an RS256 key pair with `jose` `generateKeyPair`, write its public JWK with a `kid` to a temporary JWKS file, and sign tokens with `SignJWT`. Mock `globalThis.fetch` with a function that fails the test on each call (R18).

- The factory starts with the `id-token` provider and the failing fetch; `GET /api/auth/providers` lists it (R7, R9).
- `GET /api/auth/login/kc` redirects to `authorizationEndpoint` with the parameters of R10 and no `code_challenge` (R10).
- `GET /api/auth/callback/kc` gives the HTML page with `no-store`; two requests with different query strings give the same body (R11).
- A correct token: `POST /api/auth/token/kc` with the session cookie and `Origin: publicUrl` gives `200` with `returnTo`; `GET /api/me` shows the name and the rights from the roles of the token (R16, R17).
- Each of these gives `400`: a wrong signature (other key, same `kid`), an unknown `kid` (with the reason of R15), another `iss`, another `aud`, two `aud` values and no `azp`, an expired `exp`, a wrong `nonce`, a wrong `state`, no login in the session (R13, R14, R15).
- A second `POST` of the same token gives `400` (R13).
- `POST /api/auth/token/kc` with another `Origin` gives `403` (R19). `POST /api/auth/token/<code provider>` gives `404` (R12).
- A missing JWKS file, a file that is not JSON, and `{"keys": []}` stop `buildHttpApp` with the provider id and the path in the message (R8).

`apps/factory/test/config.test.ts`:

- A provider with no `flow` gets `code` from the defaults (R1).
- `flow: id-token` with `clientSecretEnv`, without `jwksFile`, or without `authorizationEndpoint` gives an error with the key of R3 (R3).
- `flow: code` with `jwksFile` is an error (R2).
- An `id-token` provider needs no environment variable, and its config has no name in `secretEnvNames` (R4).

The current tests of `auth.test.ts`, `config.test.ts`, `config-defaults.test.ts`, and `no-comments.test.ts` pass (R21, R22).

## Out of scope

- An automatic update of the JWKS file, or a fetch of the keys from the provider.
- Changes to the dashboard login page.
- Logout at the provider (single logout).
- The `form_post` response mode and the code flow with PKCE in the browser.
- The `userinfo` reply in the `id-token` flow.
