# AI Factory

AI Factory moves a task from a tracker issue to a pull request. It starts coding agents in containers and updates the task status.

Status: stage 3. Claude Code and Copilot CLI run in Docker containers, on this host or on remote runners. The simulated agent and runner are for tests. `README.md` tells how to start the factory.

## Read first

- `docs/DECISIONS.md` contains all design decisions and open questions. Read it before you propose a change.

## Rules for agents

- This file is the source of the rules. `CLAUDE.md` is a symbolic link to this file.
- Skills stay in `.agents/skills/`. `.claude/skills` is a symbolic link to that folder.
- Write documents in Simplified Technical English.
- Record each new architecture decision in `docs/DECISIONS.md`: the parts, their boundaries, the data flow, the owner of a state, the security, or a constraint of an external system. Do not record a decision about the screens, the style of the code, or the tools. Write only the decisions that are true now, with their reasons. Change a decision in its place. Do not write dates, statuses, stages, issue numbers, or history in it.
- Do not write a list of the tools and the approaches that were not selected, in any document.
- Do not write comments in the code of `apps/*/src`, `packages/*/src`, and `apps/*/test`. Use a name, a type, or a test in place of a comment. `apps/factory/test/no-comments.test.ts` fails for each comment that is not permitted.
  - Permitted: a tool directive (`biome-ignore`, `@ts-expect-error`, `#!`) and a comment that starts with `why:`.
  - A `why:` comment tells only a constraint of an external system, a Temporal replay rule, a race, or a non-obvious limit. Example: `// why: GitHub gives 404, not 403, for a private repository with no access.`
  - A `//` line directly after a `why:` line is part of it.
  - If a comment records a design decision, write it in `docs/DECISIONS.md`.
  - Do not write a section divider, commented-out code, or a history of changes ("now uses X").
- In YAML, shell, Dockerfile, and CSS files, and in configuration examples, keep the comments that tell a person how to set a value. Do not write other comments there too.
- Keep tool directives (`biome-ignore`, `@ts-expect-error`, `#!`, `# syntax=`).
- When you change code, remove or correct each `why:` comment that the change makes false.
- When a change affects security, update `SECURITY.md` in the same commit. Examples: what text goes to the agent and who can write it (a task source, an author check), which secrets and tokens the agent gets, the permissions and the network of the agent container, the login and the access to the dashboard, a new port or mount in `compose.yaml`, a fix of an item in "Known gaps". Read `SECURITY.md` before you change these parts.
- When you change the pipeline settings, update `docs/PIPELINE.md` in the same commit. The pipeline settings are the schemas in `apps/factory/src/pipeline/schema.ts`, `pipeline` in `apps/factory/factory.defaults.yaml`, and the round and spec change limits in `apps/factory/src/temporal/workflow/task.ts` and `apps/factory/src/temporal/workflow/follow-pr.ts`.
- When a change adds or changes something that a user sets, sees, or does, update the user documents in the same commit. `docs/DECISIONS.md` alone is not sufficient. Examples: a key of `factory.yaml`, a step setting, a page or a button of the dashboard, a command, a branch name, a new behavior of a restart or a PR round.
  - `README.md`: how to set and use it, with a short example. Add each new top-level key of `factory.yaml` to "Other settings in `factory.yaml`" or to its own section.
  - `docs/PIPELINE.md`: the pipeline settings and the task flow.
  - `docs/ARCHITECTURE.md`: a new part, data flow, or state of a task.
  - `charts/ai-factory/README.md`: a change of the Kubernetes install.
  - Search the documents for the old name or behavior, and correct each place that the change makes false.
- Do not write a default value of a setting in the code. Write it in `apps/factory/factory.defaults.yaml`. Do not change `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`: the replay of old tasks needs these values.
