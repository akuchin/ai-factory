# AI Factory

AI Factory moves a task from a tracker issue to a pull request. It starts coding agents in containers and updates the task status.

Status: stage 1. The dashboard and the control plane work with a simulated agent and runner. `README.md` tells how to start the factory.

## Read first

- `docs/DECISIONS.md` contains all design decisions and open questions. Read it before you propose a change.

## Rules for agents

- This file is the source of the rules. `CLAUDE.md` is a symbolic link to this file.
- Skills stay in `.agents/skills/`. `.claude/skills` is a symbolic link to that folder.
- Write documents in Simplified Technical English.
- Record each new decision in `docs/DECISIONS.md`.
