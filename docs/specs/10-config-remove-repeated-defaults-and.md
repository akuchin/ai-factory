## Summary

**Problem**
- The factory settings code writes the same default values two times, and writes two token variable names as plain text in more than one file. A change in one place can silently not reach the other place.
- The list of agent names in the settings and the list of agents that the factory starts are separate. Nothing makes sure that they agree.

**Idea**
- The validation library (zod) can fill an absent settings block from the defaults of its fields. We use this, so each default is written one time.
- Each token variable name gets one named constant next to its agent, and the settings code uses it.
- The agent names become one list. The settings use it, and the start code must give one agent for each name, else the type check fails.

**What the agent will do**
1. Replace the repeated block defaults of five settings blocks in `apps/factory/src/config.ts` with "use the field defaults", so each value is written one time.
2. Add a constant for the Claude Code token variable in `apps/factory/src/agent/claude-code.ts`, and use it and the existing Copilot constant in `apps/factory/src/config.ts`.
3. Make one exported list of agent names in `apps/factory/src/config.ts`, and type the agent table in `apps/factory/src/main.ts` with it.
4. Add tests in `apps/factory/test/config.test.ts` that lock the default values of the settings.

**Result**
- Before: a default or an agent name must be changed in two places by hand. After: one place, and the type check finds a missing agent.
- The operator sees no change: `factory.yaml` gives the same settings as before.

**No change**
- `factory.yaml` format, the pipeline settings and `docs/PIPELINE.md`, the agents' behavior, the dashboard.

**Risks and assumptions**
- Assumption: zod 4.6 fills an absent block from the field defaults and then runs the model transform (checked by hand).
- Risk: the settings code now loads the Claude Code agent file for one constant. That file does not load the settings code, so there is no import loop.

## Goal

Remove duplicated default values and string literals from `apps/factory/src/config.ts`, and make one source for the agent IDs. The parsed configuration stays the same.

## Current behavior

- `claude`, `copilot`, `github`, `simulation`, and `temporal` in `FileSchema` (`apps/factory/src/config.ts` lines 78, 96, 106, 141, 179) have `.default({...})` with a full copy of the field defaults.
- `'COPILOT_GITHUB_TOKEN'` is a literal in the `reserved` set (line 227). `apps/factory/src/agent/copilot-cli.ts` already exports `COPILOT_TOKEN_ENV` with this value.
- `'CLAUDE_CODE_OAUTH_TOKEN'` is a literal in `secretEnvNames` (line 282) and in the `credentialEnv` default (line 72). There is no constant.
- `'COPILOT_GITHUB_TOKEN'` is also a literal in the `copilot.credentialEnv` default (line 91).
- `AgentId = z.enum(['simulated', 'claude-code', 'copilot-cli'])` (line 53) is not exported. `main.ts` builds `agents: Record<string, Agent>` with its own keys. Nothing compares the two lists.

## Required behavior

- Each default value is written one time in `FileSchema`.
- Each credential variable name is one named constant.
- The agent IDs come from one exported constant array. `main.ts` cannot compile if the `agents` table has a missing or an extra ID.
- `loadConfig` returns the same values as before for each input.

## Requirements

- R1. `claude`, `copilot`, `github`, `simulation`, and `temporal` in `FileSchema` use `.prefault({})` and no `.default({...})` with field values.
- R2. With none of these five blocks in `factory.yaml`, `loadConfig` returns:
  `claude = { models: CLAUDE_MODELS, credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN'], image: 'factory/agent-base:1' }`,
  `copilot = { models: COPILOT_MODELS, credentialEnv: ['COPILOT_GITHUB_TOKEN'], image: 'factory/agent-base:1' }`,
  `github = { write: false }`, `simulation = { stepSeconds: 12 }`,
  `temporal = { namespace: 'default', taskQueue: 'factory', uiUrl: 'http://localhost:8233' }`.
- R3. A block with only some fields (for example `claude: { image: x }`) gets the defaults of the other fields, as before.
- R4. `claude` and `copilot` stay strict: an unknown key (for example the old `claude.model`) gives a configuration error.
- R5. `apps/factory/src/agent/claude-code.ts` exports `CLAUDE_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'`.
- R6. `config.ts` has no string literal `'CLAUDE_CODE_OAUTH_TOKEN'` or `'COPILOT_GITHUB_TOKEN'` in code. It uses `CLAUDE_TOKEN_ENV` and `COPILOT_TOKEN_ENV` in the `credentialEnv` defaults, the `reserved` set, and `secretEnvNames`. Comments can keep the names.
- R7. `config.ts` exports `AGENT_IDS = ['simulated', 'claude-code', 'copilot-cli'] as const` and the type `AgentId` (the union of these IDs). The zod schema of the agent uses `z.enum(AGENT_IDS)`.
- R8. `main.ts` types the agent table as `Record<AgentId, Agent>`. `pnpm typecheck` fails if an ID is missing in the table or if the table has an ID that is not in `AGENT_IDS`.
- R9. An environment still must not set `CLAUDE_CODE_OAUTH_TOKEN` or `COPILOT_GITHUB_TOKEN`, and `secretEnvNames` still contains both names.
- R10. All tests in `apps/factory/test/config.test.ts` pass with no change of the existing tests. `pnpm typecheck` and `pnpm test` pass.

## Design

```mermaid
flowchart LR
  A[AGENT_IDS in config.ts] --> B[z.enum: agent settings]
  A --> C[type AgentId]
  C --> D[main.ts: Record AgentId to Agent]
  E[CLAUDE_TOKEN_ENV in claude-code.ts] --> F[config.ts defaults, reserved, secretEnvNames]
  G[COPILOT_TOKEN_ENV in copilot-cli.ts] --> F
```

- `.prefault({})`: zod 4 parses `{}` through the inner object when the input is `undefined`. The inner `.default()` values fill the fields, and the `.transform` of `claude` and `copilot` runs after it. Order: `z.object({...}).strict().prefault({}).transform(...)`. A manual check with zod 4.6.7 gave the expected values.
- Import loop check: `claude-code.ts` and `copilot-cli.ts` import `container-agent.ts`, `util.ts`, and type-only modules. None of them imports `config.ts` at run time. `config.ts` can import the two constants.
- `AgentId` today is a zod schema with the same name. Rename the schema (for example `AgentIdSchema`) and export the type `AgentId = (typeof AGENT_IDS)[number]`.
- `main.ts`: `const agents: Record<AgentId, Agent> = {...}`. An object literal with an extra key or a missing key fails the type check. `createActivities` and `RepoChecker` take `Record<string, Agent>` and `string[]`. `Record<AgentId, Agent>` is assignable to `Record<string, Agent>`, so they do not change.
- Do not change the `id` fields of the agent classes. They are out of scope.
- No pipeline setting changes (`pipeline/load.ts`, `defaultPipeline()`, workflow limits), so `docs/PIPELINE.md` does not change. No decision in `docs/DECISIONS.md` changes.

## Tests

- Add to `apps/factory/test/config.test.ts`: "gives the defaults of the settings blocks that factory.yaml does not have". Load `base` plus one repository, and compare `claude`, `copilot`, `github`, `simulation`, `temporal` with the values of R2 (`toEqual`).
- Add: "fills the other fields of a block that has only some fields". `claude: { image: custom:1 }` and `temporal: { namespace: n }` give the other defaults of R2.
- The existing tests at lines 46 and 61 (`claude.model`, `copilot.model` give an error) cover R4.
- Add: `AGENT_IDS` equals `['simulated', 'claude-code', 'copilot-cli']`, and `agent: claude-code` loads (with a docker runner) while `agent: other` gives an error.
- The existing tests at lines 180-181 cover R9.
- `pnpm typecheck` covers R8.

## Out of scope

- Other defaults in `FileSchema` (`runners`, `secrets`, `environments`), which have no repeated inner values.
- A change of the `id` fields in the agent classes, or a registry of agents.
- `ANTHROPIC_API_KEY` support and other credential names.
- Changes to `docs/PIPELINE.md`, `docs/DECISIONS.md`, or `factory.yaml`.
