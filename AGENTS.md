# AI Factory

AI Factory moves a task from a tracker issue to a pull request. It starts coding agents in containers and updates the task status.

Claude Code, Copilot CLI, and OpenCode run in Docker containers, on this host or on remote runners. The simulated agent and runner are for tests. `README.md` tells how to try the factory with the simulated agent. `docs/CONFIGURATION.md` tells how to configure it. `README.md` also tells how to start and use it. `docs/USAGE.md` tells about the dashboard and the task flow. `docs/OTHERS.md` tells about the other topics.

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
  - `docs/CONFIGURATION.md`: only the settings: a key of `factory.yaml`, an environment variable, an access, a runner, a login. Tell how to set it, with a short example. Add each new top-level key of `factory.yaml` to "Other settings in `factory.yaml`" or to its own section.
  - `docs/USAGE.md`: what a user sees or does in the dashboard and in a task: a page or a button of the dashboard, the spec review, an epic, the task branch, the reports, the API tokens.
  - `docs/OTHERS.md`: all other things that a user does and that are not a setting: a command, the HTTPS setup, the move of the factory, the Kubernetes install, the development.
  - `docs/SIMULATION.md`: the simulated agent, the simulated runner, the `sim` block, and `sim:seed`.
  - `README.md`: only the quick start with the simulated agent, "Start" (the commands and the ports), and "Use" (the issue label, the status labels, the task steps). Keep it short: write the details in the other documents.
  - `docs/MCP.md`: the MCP server (`apps/mcp`): its tools, its variables, and how to connect to it. Do not write it in `docs/CONFIGURATION.md`, `docs/USAGE.md`, or `docs/OTHERS.md`.
  - `docs/PIPELINE.md`: the pipeline settings and the task flow.
  - `docs/ARCHITECTURE.md`: a new part, data flow, or state of a task.
  - `charts/ai-factory/README.md`: a change of the Kubernetes install.
  - Search the documents for the old name or behavior, and correct each place that the change makes false.
- Do not write a default value of a setting in the code. Write it in `apps/factory/factory.defaults.yaml`. Do not change `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`: the replay of old tasks needs these values.
