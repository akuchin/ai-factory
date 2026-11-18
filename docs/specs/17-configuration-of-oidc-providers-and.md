## Summary

**Problem**
- Each person who can open the dashboard sees all tasks of all repositories and can approve each spec. The factory configuration cannot tell which company login providers to trust or which team may see or approve which repository.

**Idea**
- The operator lists the company login providers (for example Keycloak and Auth0) and, for each repository, the role names that can view and the role names that can approve. A list of admin roles gets all rights.
- One small pure function reads the roles of a person from the data that the login provider sends, and one function answers "can this person do this action on this repository". The later stories of the epic connect the login and the routes to these two functions.
- With no provider in the configuration, the factory works as now: one user with all rights.

**What the agent will do**
1. Add the provider list, the admin roles, and the view and approve roles of each repository to the configuration schema in `apps/factory/src/config.ts`, with clear start errors for a duplicate provider and a missing client secret variable.
2. Add the new file `apps/factory/src/http/access.ts` with the user type, the "no login" user, the roles reader, and the rights check.
3. Add tests in `apps/factory/test/config.test.ts` and a new `apps/factory/test/access.test.ts`.
4. Add the section "Access to repositories" to `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`, and point the old login sections to it.
5. Add the new keys as comments to `factory.example.yaml`.

**Result**
- Before: the configuration has no place for login providers and repository roles. After: the operator can write them, and a wrong provider setting stops the factory at the start with a clear message.
- The dashboard and the API behave as before: no login and no change of rights yet.

**No change**
- No login route, no session, no change of the API routes, of the dashboard, or of the database. These are the next stories of the epic.
- The public address of the dashboard is already a setting; it stays as it is.

**Risks and assumptions**
- Each provider must give at least one place of the roles; a provider with no such place would give no rights to anyone, so the configuration refuses it.
- The client secret variables are added to the list of values that the event log hides, although no run gets them.
- The design replaces the old proposal "join the login account and the GitHub account by email" in `docs/DECISIONS.md`: a user is now the pair of the provider and the account ID in that provider.

## Goal

Add the configuration of the OIDC providers and of the repository roles, and the pure access logic (`rolesFrom()`, `can()`), for the epic #17. The behavior of the factory does not change in this story.

## Current behavior

- `FileSchema` in `apps/factory/src/config.ts` already has `publicUrl` (a required URL). It has no `authProviders`, no `admins`, and no `access` on a repository.
- `apps/factory/src/http/` has no access logic. Each route permits each request.
- `docs/DECISIONS.md` "User login" and "Identity" describe a Keycloak-only `oidc` mode and a join by email. There is no section "Access to repositories" in `docs/DECISIONS.md` or `docs/ALTERNATIVES.md`.

## Required behavior

- `factory.yaml` can contain `authProviders`, `admins`, and `access` on each repository. All three are optional.
- `loadConfig()` normalizes each role value (one string or a list) to a list of strings, and stops with a clear error for a duplicate provider `id` or a missing client secret variable.
- `access.ts` gives `rolesFrom()`, the `User` type, the `none` user, and `can()`.
- Nothing calls `can()` yet in the routes. The factory behaves as now with and without providers.

## Requirements

- R1. `FileSchema` accepts `authProviders`: a list of strict objects `{ id, name, issuer, clientId, clientSecretEnv, rolesClaims }`. `id` uses lowercase letters, digits, and dashes (it goes into a URL path in the story `oidc-login`) and is not `none` (the id of the "no login" user). `name` and `clientId` are non-empty strings. `issuer` is a URL. `clientSecretEnv` is an environment variable name (`EnvName`). `rolesClaims` is a non-empty list; each item is a non-empty string or a non-empty list of non-empty strings. Default: `[]`.
- R2. `FileSchema` accepts `admins`: one role name or a list of role names. A role name is a non-empty string. Default: `[]`. `Config.admins` is always `string[]`.
- R3. Each item of `repositories` accepts `access: { viewers, approvers }` (strict object). Each value is one role name or a list; each is optional with default `[]`. `access` is optional. `RepoConfig.access` is always `{ viewers: string[]; approvers: string[] }`.
- R4. `Config.authProviders` is always a list. An empty list is the `none` mode. `authMode(config)` in `access.ts` returns `'none'` for an empty list and `'oidc'` for a non-empty list.
- R5. Two providers with the same `id` stop `loadConfig()` with an error that names the `id`.
- R6. A provider whose `clientSecretEnv` variable is not set or is empty in the environment stops `loadConfig()` with an error that names the provider `id` and the variable name. The error does not contain a secret value. `Config` keeps only the variable name, not the value.
- R7. The names of all `clientSecretEnv` variables are in `Config.secretEnvNames`.
- R8. `rolesFrom(claims, rolesClaims)` returns the roles from each place, joined, with no duplicates, in the sequence of the first occurrence. A string place is one top-level key, also when it contains dots (`https://ai-factory/roles`). A list place is a path of keys through nested objects. A missing place, a path through a value that is not a plain object, or a value that is not a string or a list of strings gives no roles from that place. In a list, items that are not strings and empty strings are ignored. A string value gives one role.
- R9. `access.ts` exports `type User = { providerId: string; sub: string; name: string; email: string | null; roles: string[] }` and `NONE_USER`, the single user of the `none` mode.
- R10. `can(user, action, repo, config)` with `action` `'view' | 'approve' | 'admin'` and `repo` a repository name (`owner/name`) or `null` for a factory-wide action:
  - `NONE_USER` → always `true`.
  - A user with a role in `config.admins` → `true` for each action and each repository, also a repository that is not in the configuration.
  - `'admin'` for another user → `false`.
  - `'approve'` → `true` only when a role of the user is in `access.approvers` of the repository.
  - `'view'` → `true` when a role of the user is in `access.viewers` or `access.approvers` of the repository.
  - A repository that is not in `config.repositories`, a `null` repository for `view`/`approve`, or a user with no roles → `false`.
  - The provider of the user has no effect: the same role name gives the same rights from each provider.
- R11. A configuration with no new keys loads to the same values as before, plus `authProviders: []`, `admins: []`, and `access: { viewers: [], approvers: [] }` on each repository.
- R12. `docs/DECISIONS.md` has the section "Access to repositories" with: OIDC providers in `factory.yaml`; roles from `rolesClaims` (ID token and userinfo); viewer, approver (also a viewer), admin; the user is the pair (provider id, `sub`); no join by email; `404` for a task with no access; a session cookie because `EventSource` cannot send a header; the caution to connect only the providers that the company controls, because a role name gives the same rights from each provider. "Identity" and "User login" point to this section, and the old email join proposal in "Identity" is replaced by a pointer.
- R13. `docs/ALTERNATIVES.md` has the section "Access to repositories" (date 2026-11-18) with the rejected options: the SDK of each provider, a bearer token in `localStorage`, a join of users by email, rights per user and not per role. The "Summary" table has a row for it.
- R14. `factory.example.yaml` shows `authProviders` (a Keycloak and an Auth0 example), `admins`, and `access` on a repository, as comments.
- R15. Type check, lint, and tests pass.

## Design

### Configuration (`apps/factory/src/config.ts`)

```ts
const RoleName = z.string().min(1);
const Roles = z.union([RoleName.transform((r) => [r]), z.array(RoleName)]).default([]);
const ClaimPlace = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const AuthProvider = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes'),
  name: z.string().min(1),
  issuer: z.string().url(),
  clientId: z.string().min(1),
  clientSecretEnv: EnvName,
  rolesClaims: z.array(ClaimPlace).min(1),
}).strict();
```

- `FileSchema`: `authProviders: z.array(AuthProvider).default([])`, `admins: Roles`, and on a repository `access: z.object({ viewers: Roles, approvers: Roles }).strict().prefault({})`.
- `loadConfig()` checks R5 and R6 after the parse, with the `bad()` helper. It reads the variable from the `env` argument, so that the tests can give it.
- `secretEnvNames` gets `...parsed.data.authProviders.map((p) => p.clientSecretEnv)`.
- `RepoConfig` gets `access` from the parsed repository through the existing spread. `/api/config` does not change: it does not send the new keys.

### Access logic (`apps/factory/src/http/access.ts`)

- No imports except types from `../config`. No I/O.
- `rolesFrom(claims: unknown, rolesClaims: (string | string[])[]): string[]`. A string place `p` is the same as the path `[p]`, so a claim name with dots is never split.
- `NONE_USER`: `{ providerId: 'none', sub: 'none', name: 'you', email: null, roles: [] }`. `can()` compares the object identity or the `providerId` `'none'`; the config refuses a provider `id` `none` so that a real user cannot match it.
- `can()` finds the repository with `config.repositories.find((r) => r.repo === repo)`. It takes `Pick<Config, 'admins' | 'repositories'>`, so that the tests can give a small object.

```mermaid
flowchart TD
  A[can user, action, repo] --> B{none user?}
  B -- yes --> T[true]
  B -- no --> C{role in admins?}
  C -- yes --> T
  C -- no --> D{action = admin or repo unknown?}
  D -- yes --> F[false]
  D -- no --> E{approve?}
  E -- yes --> G{role in approvers?}
  E -- no --> H{role in viewers or approvers?}
  G -- yes --> T
  G -- no --> F
  H -- yes --> T
  H -- no --> F
```

### Documents

- `docs/DECISIONS.md`: new section "Access to repositories" under "Detailed flows and rules", after "Identity". The table in "Identity" changes `oidc` "with Keycloak" to "with one or more OIDC providers".
- `docs/ALTERNATIVES.md`: new section at the end and a row in "Summary".
- `factory.example.yaml`: commented block after `publicUrl` for `authProviders` and `admins`, and commented `access` in the repository example.

## Tests

`apps/factory/test/config.test.ts` (with the existing `load()` helper; it gets an optional `env` argument for the secret variables):

- No new keys: `authProviders` `[]`, `admins` `[]`, `access` with empty lists (R11).
- A full example with two providers, a string place and a list place, `admins` as a string, `access.viewers` as a string, and `access.approvers` as a list: all role values are lists (R1–R4).
- A duplicate provider `id` → error with the `id` (R5).
- A missing secret variable → error with the provider `id` and the variable name (R6).
- The secret variable name is in `secretEnvNames` (R7).
- An empty `rolesClaims`, an unknown key in a provider, and an unknown key in `access` → error.
- The provider `id` `none` → error.

New `apps/factory/test/access.test.ts`:

- `rolesFrom()`: a top-level claim; the path `[resource_access, ai-factory, roles]`; realm and client roles together with a duplicate removed; the claim `https://ai-factory/roles`; a missing place; a string value; a list with a number in it; a path through a list or a string (R8).
- `can()`: viewer (view yes, approve no), approver (view and approve yes), admin (each action, also an unknown repository), a role from `access` in the list form, a user with no role, a repository that is not in the configuration, `admin` for a non-admin user, the same role from two providers, and `NONE_USER` (R10).

## Out of scope

- The login, the session cookie, `/api/me`, `401`, and the issuer discovery check (story `oidc-login`).
- The rights on each route and the filtered lists (story `route-access`).
- The user who approved a spec and the comment author (story `audit-user`).
- The dashboard login page and buttons (story `dashboard-login`).
- The `README.md` provider guide for Keycloak and Auth0.
