# AI Factory

AI Factory moves a task from a tracker issue to a pull request. It starts coding agents in containers and updates the task status.

Claude Code, Copilot CLI, and OpenCode run in Docker containers, on this host or on remote runners. The simulated agent and runner are for tests. `README.md` tells how to try the factory with the simulated agent. `docs/CONFIGURATION.md` tells how to configure it. `README.md` also tells how to start and use it. `docs/USAGE.md` tells about the dashboard and the task flow. `docs/OTHERS.md` tells about the other topics.

## Read first

- `docs/DECISIONS.md` contains all design decisions and open questions. Read it before you propose a change.

## Rules for agents

- This file is the source of the rules. `CLAUDE.md` is a symbolic link to this file.
- Skills stay in `.agents/skills/`. `.claude/skills` is a symbolic link to that folder.
- Write documents in Simplified Technical English.
- `docs/DECISIONS.md` keeps only the large architecture decisions. Most changes add nothing to it. A feature or a story never gets its own section there. Add or change a decision only for these subjects:
  - a key point of the human in the loop: where the factory stops a task and waits for a person;
  - the infrastructure: the services, the deploy, the containers, the network;
  - the runners and the agents in them;
  - the database and Temporal, only when the decision is a rule for all the code (for example, a replay rule).
  - Do not write how a feature works: its events, its edge cases, its access checks, its tables, or its routes. The code, the tests, `docs/ARCHITECTURE.md`, and `SECURITY.md` have them.
  - Do not write a decision about the screens, the style of the code, or the tools. Write only the decisions that are true now, with their reasons. Change a decision in its place. Do not write dates, statuses, stages, issue numbers, or history in it.
- Do not write a list of the tools and the approaches that were not selected, in any document.
- Do not write comments in the code of `apps/*/src`, `packages/*/src`, and `apps/*/test`. Use a name, a type, or a test in place of a comment. `apps/factory/test/no-comments.test.ts` fails for each comment that is not permitted.
  - Permitted: a tool directive (`biome-ignore`, `@ts-expect-error`, `#!`) and a comment that starts with `why:`.
  - A `why:` comment tells only a constraint of an external system, a Temporal replay rule, a race, or a non-obvious limit. Example: `// why: GitHub gives 404, not 403, for a private repository with no access.`
  - A `//` line directly after a `why:` line is part of it.
  - If a comment records a design decision, remove it. Write the decision in `docs/DECISIONS.md` only when it matches the rule above.
  - Do not write a section divider, commented-out code, or a history of changes ("now uses X").
- In YAML, shell, Dockerfile, and CSS files, and in configuration examples, keep the comments that tell a person how to set a value. Do not write other comments there too.
- Keep tool directives (`biome-ignore`, `@ts-expect-error`, `#!`, `# syntax=`).
- When you change code, remove or correct each `why:` comment that the change makes false.
- Write a test only for a behaviour that can break. Before you add a test, name the change of the production code that makes it red. If only an edit of a literal makes it red, do not write it.
  - A test of a protection (login, access, secrets, escape of untrusted text, approval, cancel) must be red when the protection is removed. Remove the protection in your local copy, run the test, and put the protection back.
  - A "does not", "waits", or "refuses" test must be able to fail. Put in the fixture what must not happen (a secret that must not leak, a time limit that must pass), and assert the state during the wait. Do not hide an error with `.catch(() => undefined)`.
  - Assert the specific error (its key or its reason), not `toThrow()` with no argument and not a text that is in each error.
  - A fake must keep each fact that matters (the name of a signal, the arguments, the order). If a fake drops it, the test cannot see the defect.
  - Do not copy a default, a constant, a map, or a prompt into a test. Read it from its source, or set the value in the test. Write a literal only for an external contract (an API, CLI flags, stored data), a security value, or the expected output of a function.
  - Do not test the text of the source code with `readFileSync` and a regexp. Use a type, a Biome rule, or a test of the behaviour. For the dashboard, move the logic to a function, or mount the component in `apps/dashboard/test/components/`. Only a rule for all the code that Biome cannot check can be a source scan.
  - Do not test TypeScript, zod, a library, a mock, or a test helper. Do not write a second test for the same behaviour: extend the first one with `it.each`.
  - Assert the result (the state, the stored row, the sent message), not the number, the order, or the arguments of internal calls. Do not assert the exact words of a log line, a screen text, or a prompt: assert the value or the marker that matters.
  - Do not use a fixed sleep. Use fake timers, the time skipping of Temporal, or `vi.waitFor`. A test must pass alone and must not depend on the other containers of the machine.
  - Tell the behaviour in the name of the test. Do not write rule codes (`R8`, `T7`) in new names.
  - When a refactor with the same behaviour makes a test red, correct the test: it tests the implementation. When you delete a test, name the test that covers the behaviour, or tell why no test is necessary.
- When a change affects security, update `SECURITY.md` in the same commit. Examples: what text goes to the agent and who can write it (a task source, an author check), which secrets and tokens the agent gets, the permissions and the network of the agent container, the login and the access to the dashboard, a new port or mount in `compose.yaml`, a fix of an item in "Known gaps". Read `SECURITY.md` before you change these parts.
- When you change the pipeline settings, update `docs/PIPELINE.md` in the same commit. The pipeline settings are the schemas in `apps/factory/src/pipeline/schema.ts`, `pipeline` in `apps/factory/factory.defaults.yaml`, and the round and spec change limits in `apps/factory/src/temporal/workflow/code-loop.ts`, `apps/factory/src/temporal/workflow/publication.ts`, and `apps/factory/src/temporal/workflow/follow-pr.ts`.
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
- When a change adds, removes, or renames a state of a task, a step, a round, a trigger, a human action, a workflow, a service, an external system, or a table, update the diagrams in the same commit. This applies also when a user sees no difference. A diagram that shows the old behavior is a defect.
  - `docs/ARCHITECTURE.md`: the Mermaid diagrams, and the text and the tables near them. Check them with `mermaid-check docs/ARCHITECTURE.md` (on a developer computer: `node packages/mermaid-check/check.mjs docs/ARCHITECTURE.md`).
  - `docs/site/architecture/`: each page here has its own text, but `details.md` includes `docs/ARCHITECTURE.md`. Update the text, the tables, and the alt texts. Do not edit `details.md` or the pages in `docs/site/guide/` and `docs/site/reference/`: they include the files of `docs/` and `README.md`.
  - `docs/site/diagrams/*.ts`: the sources of the site diagrams. `docs/site/README.md` tells the format. The site draws them, so there are no generated files. After a change, run `pnpm docs:build`: it fails for an unknown diagram or node, and for overlaps of arrows, nodes, and labels. It does not check all that a reader sees (`docs/site/README.md` tells what): look at the page in a browser. If no browser is available (for example, in the agent container), tell in your report that a person must look at the diagram.
- There are two agent images: `ai-factory-base`, and `ai-factory-web`, which adds only Chromium to it for browser tests. The legacy images `agent-base` and `agent-*` are removed: do not add them again, and do not put an agent CLI or a language in an image. The agent CLI comes from `tools` of the agent, and the tools of a project come from `tools` of its environment.
- Do not write a default value of a setting in the code. Write it in `apps/factory/factory.defaults.yaml`. Do not change `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`: the replay of old tasks needs these values.
