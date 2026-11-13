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
- When you change the pipeline settings, update `docs/PIPELINE.md` in the same commit. The pipeline settings are `FileSchema` in `apps/factory/src/pipeline/load.ts`, `defaultPipeline()` in `packages/shared/src/pipeline.ts`, and the round and spec change limits in `apps/factory/src/temporal/workflows.ts`.
