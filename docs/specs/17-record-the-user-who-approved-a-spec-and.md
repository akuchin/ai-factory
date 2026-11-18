## Summary

**Problem**
- With the company login on, the task page and the PR say only "approved by a person". Each spec comment shows the author "you", and each person can delete each open comment.

**Idea**
- When a logged-in person approves a spec, the dashboard server adds the login identity and the name of the person to the approval message for the task process. The database keeps them beside the approval kind. A new comment keeps its author in the same way, and only the author or an approver of the repository can delete it. With no login configured, nothing changes.

**What the agent will do**
1. Add a migration in `apps/factory/migrations/` with the approver and the comment author columns.
2. Pass the person from the approve and answers requests in `apps/factory/src/http/server.ts` through `temporal/workflows.ts`, `task.ts`, and `epic.ts` to `db/store.ts`, so the approval records who did it.
3. Write the author name on comments and refuse a delete of the comment of another person by a non-approver, in `server.ts`.
4. Show the name in the PR text (`apps/factory/src/github/pr.ts`) and on the task page (`apps/dashboard/src/components/SpecReview.vue`), and add the rules to `docs/DECISIONS.md`.

**Result**
- "approved by a person" → "approved by Anna Smith"; comment author "you" → the name of the person; a viewer deletes only the own comments.

**No change**: the approval kinds, the flow report, the rights of other routes (story "route-access"), the login page and hidden buttons (story "dashboard-login"), and old or factory comments.

**Risks and assumptions**
- Tasks in review now keep working: the person in the approval message is optional, and then no name is recorded. Old comments have no author identity, so only an approver can delete them.
- The name goes into the approval data of the task detail, not into a new field of the task list. Comments get a flag "mine" for the later dashboard story.

## Goal

The task page, the PR description, and the spec comments show the name of the person who did the action. A person can delete only the own spec comments, or each comment when the person is an approver of the repository.

## Current behavior

- `approveSpecSignal` in `apps/factory/src/temporal/workflows.ts` carries only `{ version }`. `specStage()` returns `{ version, by: 'person' }` for a manual approval.
- `commitSpec()` in `apps/factory/src/temporal/task.ts` and `startEpic()` in `apps/factory/src/temporal/epic.ts` call `store.setApprovedSpec(taskId, version, path, sha, by)`. The table `tasks` keeps only `approved_spec_by` (the kind).
- `TaskDetail.approvedSpec` in `packages/shared/src/api.ts` is `{ version, path, sha, by }`. `prBody()` in `apps/factory/src/github/pr.ts` writes "approved by a person". `SpecReview.vue` writes `APPROVED_BY[approved.by]`.
- `POST /api/tasks/:id/comments` and `POST /api/tasks/:id/spec/answers` in `apps/factory/src/http/server.ts` write `author: 'you'`.
- `DELETE /api/tasks/:id/comments/:commentId` removes each open comment that no run used, for each caller.
- `requestUser(req)` in `apps/factory/src/http/auth.ts` gives the session user (`providerId`, `sub`, `name`, `email`, `roles`), or `NONE_USER` (`providerId: 'none'`, `name: 'you'`) in the `none` mode. `can(user, 'approve', repo, config)` in `apps/factory/src/http/access.ts` is true for each action in the `none` mode.

## Required behavior

- A manual approval by a session user records the provider ID, the `sub`, and the name of the user with the approval of the spec or the plan.
- An automatic approval, an approval after the timeout, an approval with no user in the signal, and an approval in the `none` mode record no user.
- The task detail and the PR description show the name when it is known.
- A new comment of a session user has `author` = the user name, and keeps the provider ID and the `sub`. In the `none` mode, `author` is `'you'` and no identity is kept.
- A delete of a comment is permitted to its author (same provider ID and `sub`) and to a user who can approve in the repository of the task. Other users get `403`.

## Requirements

- R1. A new migration `apps/factory/migrations/0017_audit_user.sql` adds the nullable `text` columns `approved_spec_user_provider`, `approved_spec_user_sub`, `approved_spec_user_name` to `tasks`, and `author_provider`, `author_sub` to `spec_comments`. `approved_spec_by` and `author` stay as now. Existing rows get `null`.
- R2. `approveSpecSignal` has the payload `{ version: number; user?: ApprovalUser }`, with `ApprovalUser = { providerId: string; sub: string; name: string }` in `packages/shared`. The handler keeps the user of the accepted approval. An approval that the handler ignores (other version, other state) does not change the kept user.
- R3. `specStage()` returns `{ version, by: 'person', user }` for a manual approval, where `user` is the user from the signal or `null`. For `auto`, `no_questions`, and `timeout`, `user` is `null`. A new review round sets the kept user to `null` with `rt.approved`.
- R4. `commitSpec` and `startEpic` get an optional input field `user: ApprovalUser | null`. They pass it to `store.setApprovedSpec`, which writes the three new columns (all `null` when no user). An activity input with no `user` (an old workflow history) writes `null`.
- R5. `POST /api/tasks/:id/spec/approve` and the approval path of `POST /api/tasks/:id/spec/answers` send `user` in the signal when `authMode(config)` is `oidc`. In the `none` mode they send no `user`.
- R6. `getTaskExtra().approvedSpec` and `TaskDetail.approvedSpec` get the field `userName: string | null`.
- R7. When `approvedSpec.by` is `person` and `userName` is not `null`, the PR description writes `, approved by <name>` instead of `, approved by a person`. The name is escaped for Markdown the same way as other user text in `pr.ts` (or has the characters `` ` ``, `*`, `_`, `[`, `]`, `<`, `>` escaped if no helper exists).
- R8. The task page writes "Approved vN by <name>" when `userName` is known, and the current text when it is not.
- R9. In the `oidc` mode, `POST /api/tasks/:id/comments` and the comments of `POST /api/tasks/:id/spec/answers` write `author` = the user name, `author_provider` = the provider ID, `author_sub` = the `sub`. In the `none` mode, `author` = `'you'` and the identity columns are `null`.
- R10. `SpecCommentDto` gets `mine: boolean`. The server sets it in the task detail reply: true when the identity of the comment is the identity of the request user. In the `none` mode, `mine` is true for each comment with `author` `'you'`.
- R11. `DELETE /api/tasks/:id/comments/:commentId`: when the comment exists and its identity is not the identity of the request user and `can(user, 'approve', task.repo, config)` is false, the reply is `403` with a clear error, and the comment stays. A missing comment gives the current `409` reply. In the `none` mode the behavior is as now.
- R12. `docs/DECISIONS.md`, section "Access to repositories", tells: the approval and the comments keep the provider ID, the `sub`, and the name; the delete rule of R11; old rows have no identity.

## Design

```mermaid
sequenceDiagram
  participant D as Dashboard
  participant S as server.ts
  participant W as task workflow
  participant A as commitSpec / startEpic
  participant DB as Postgres
  D->>S: POST spec/approve
  S->>S: requestUser(req)
  S->>W: approveSpecSignal {version, user}
  W->>W: specStage returns {version, by, user}
  W->>A: activity input {taskId, version, by, user}
  A->>DB: setApprovedSpec(..., by, user)
```

- Workflow compatibility: the signal field and the activity input field are optional. Temporal does not compare the activity input on a replay, so no `patched()` marker is needed. A running workflow that got a signal with no `user` records `null`.
- `rt` in `workflows.ts` gets `approvedUser: ApprovalUser | null`, set in the signal handler together with `rt.approved`, and reset with it.
- `applyPlan` in the epic workflow passes the `user` of `specStage()` to `startEpic`. `startEpic` passes it to `store.setApprovedSpec` instead of the fixed call with `'person'` only.
- `store.setApprovedSpec(taskId, version, path, sha, by, user = null)`. `getTaskExtra` reads `approved_spec_user_name` into `approvedSpec.userName`. The provider ID and the `sub` stay in the database for the audit and are not in the DTO.
- `store.addComment` gets the optional fields `authorProvider`, `authorSub`. A new store method `commentAuthor(taskId, commentId)` returns `{ providerId, sub } | null | undefined` (`undefined`: no comment) for the delete check. An alternative is to add the check into the `delete` query; the separate read is simpler to test and gives a different code for `403` and `409`.
- `mine` is computed in `server.ts` where the task detail is built (the `comments` list), with the store returning the identity columns in an internal row type. The identity is not sent to the browser.
- A helper in `server.ts`, for example `sameUser(user, providerId, sub)`, compares the pair. A user is the pair (provider ID, `sub`), as the decision "Access to repositories" tells. The name is not used for the check.
- The story "route-access" adds the view check to each route. This story adds only the author check of the delete route; it uses `can()` directly so that it does not depend on the order of the two stories.

## Tests

- `store-pg.test.ts`: `setApprovedSpec` with a user saves and reads the name in `approvedSpec.userName`; with no user the name is `null`. `addComment` with an identity saves it, and `commentAuthor` reads it; an unknown comment gives `undefined`.
- Workflow test (`epic-workflow.test.ts` or the task workflow test): an approval signal with a user gives `commitSpec` / `startEpic` the user; an approval with no user gives `null`; an auto approval gives `null`.
- `pr.test.ts`: the PR body shows `approved by Anna Smith` for `by: 'person'` with a name, the old text with no name, and escapes Markdown characters in the name.
- `http.test.ts` (or `auth.test.ts` with a session of given roles): in the `oidc` mode, the approve request sends the signal with the session user; a new comment has the user name in `author`; the author can delete the comment; another viewer gets `403` and the comment stays; an approver can delete it; `mine` is true only for the own comments.
- `http.test.ts` in the `none` mode: `author` is `'you'`, the signal has no user, each delete works as before.
- Type check, lint, and tests pass.

## Out of scope

- The view and approve checks of the other routes and the filtered lists (story "route-access").
- The login page, the user name in the header, and the hidden buttons of the dashboard (story "dashboard-login"). The dashboard can later use `mine` to hide the delete button.
- A name for the other actions (stop, retry, cancel, request changes, resolve a comment). The issue asks only for the spec approval and the comments.
- A change of the flow report or of the kinds of approval.
- A backfill of old rows.
