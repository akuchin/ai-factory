# AI Factory

AI Factory moves a task from a tracker issue to a pull request. It starts coding agents in containers and updates the task status.

Status: stage 1. The dashboard and the control plane work with a simulated agent and runner. `README.md` tells how to start the factory.

## Read first

- `docs/DECISIONS.md` contains all design decisions and open questions. Read it before you propose a change.
- `docs/ALTERNATIVES.md` contains the tools and the approaches that were not selected, with the reasons. Read it before you propose a tool.

## Rules for agents

- This file is the source of the rules. `CLAUDE.md` is a symbolic link to this file.
- Skills stay in `.agents/skills/`. `.claude/skills` is a symbolic link to that folder.
- Write documents in Simplified Technical English.
- Record each new decision in `docs/DECISIONS.md`.
- Record each tool or approach that was examined and not selected in `docs/ALTERNATIVES.md`. Do not add it to `docs/DECISIONS.md`.
- Do not write comments that only repeat the code. A comment must tell what the code cannot tell: the reason for a decision, a limit, a constraint of an external system, a non-obvious side effect, or an example of a data format. Do not write these comments:
  - A comment that repeats the name of a function, a type, a field, or a variable in words (`/** The task branch of an issue. */` on `taskBranch()`).
  - A comment that tells what the next line does when the line is clear (`// Start the server`).
  - A summary of a function, a class, or a type that the name and the body already show (`/** Writes the end of the run in the database and in the log. */` on `finishRun()`, `/** One agent run in one workspace. */`).
  - A comment on a field or a parameter that only adds an obvious detail to the name (`/** The spec save throws, after the delay. */` on `saveFails`).
- No comment is the default. Write one only when a new reader would make an error without it.
  - Section dividers, commented-out code, and a history of changes ("now uses X", "fixed Y", "added for Z").
  - A TODO with no issue link and no clear next step.
- Keep tool directives (`biome-ignore`, `@ts-expect-error`, `#!`, `# syntax=`) and the comments in configuration examples that tell a person how to set a value.
- When you change code, remove or correct each comment that the change makes false.
- When you change the pipeline settings, update `docs/PIPELINE.md` in the same commit. The pipeline settings are the schemas in `apps/factory/src/pipeline/schema.ts`, `pipeline` in `apps/factory/factory.defaults.yaml`, and the round and spec change limits in `apps/factory/src/temporal/workflow/task.ts` and `apps/factory/src/temporal/workflow/follow-pr.ts`.
- Do not write a default value of a setting in the code. Write it in `apps/factory/factory.defaults.yaml`. Do not change `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`: the replay of old tasks needs these values.
