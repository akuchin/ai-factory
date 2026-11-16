## Summary

**Problem**
- When the operator sets both the Claude subscription token and the Anthropic API key, Claude Code gets both. Claude Code then selects one by its own rules, and it can charge the API key and not the subscription. The comments and the README say that only the first variable that is set goes to the agent.
- The check of `factory.yaml` lets an environment (the per-repository container settings) set the Claude token when the operator changed the list of Claude credential variables.

**Idea**
- The factory already selects only the first set variable for Copilot. We move this selection to the shared code of the two agents, so Claude also gets exactly one credential, under its own name.
- We keep one fixed list of the variable names that the agent tools read for their credentials. The configuration check and the secret redaction both use this list, so they cannot become different again.

**What the agent will do**
1. Change the shared agent code in `apps/factory/src/agent/container-agent.ts` to select only the first set credential variable, and use it in Claude Code and in Copilot CLI (`copilot-cli.ts`).
2. Add one list of the agent credential variable names in a new file `apps/factory/src/agent/credentials.ts`, and build the forbidden environment variables and the secret names in `apps/factory/src/config.ts` from it.
3. Add tests for two set variables and for the configuration check.
4. Record the rule in `docs/DECISIONS.md` and correct the comment in `claude-code.ts`.

**Result**
- Both the subscription token and the API key are set → before: Claude Code gets both; after: Claude Code gets only the first one of the list.
- An environment sets `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` → before: accepted when the list was changed; after: the factory refuses the configuration.

**No change**
- Copilot CLI behavior, the default credential lists, the container start, and the way the repository tokens are given.

**Risks and assumptions**
- An existing environment that sets `ANTHROPIC_API_KEY` for its own use will now fail the configuration check. We assume that no environment does this.
- This keeps the "first variable" rule of the README and `docs/DECISIONS.md`. It does not change a decision.

## Goal

The comment and the code tell the same rule: an agent gets exactly one credential, the first variable of `credentialEnv` that is set. The reserved variable names and the secret names come from one list.

## Current behavior

- `ContainerAgentSettings.credentialEnv` (`apps/factory/src/agent/container-agent.ts:29`) says: "The first variable that is set is used."
- `ContainerAgent.credentialValues()` (`container-agent.ts:208-220`) returns all set variables. `ContainerAgent.credentials()` (`container-agent.ts:223-225`) returns them all, so `ClaudeCodeAgent` gives all of them to the `claude` command (`container-agent.ts:440`).
- `CopilotCliAgent.credentials()` (`copilot-cli.ts:60-63`) takes the first value of `credentialValues()` and gives it as `COPILOT_GITHUB_TOKEN`.
- The `claude.credentialEnv` comment in `config.ts:78`, `README.md:183`, and `factory.example.yaml:24` say "the first variable that is set".
- `config.ts:243-250` builds `reserved` from `HOME`, `PATH`, `USER`, `COPILOT_TOKEN_ENV`, `claude.credentialEnv`, and `copilot.credentialEnv`. It does not contain `CLAUDE_TOKEN_ENV`. With `claude.credentialEnv: [MY_TOKEN]`, an environment can set `CLAUDE_CODE_OAUTH_TOKEN`. `claude-code.ts:5` says that an environment must not set it.
- `config.ts:315-322` builds `secretEnvNames` from `CLAUDE_TOKEN_ENV` and the two `credentialEnv` lists, but not from `COPILOT_TOKEN_ENV`. `ANTHROPIC_API_KEY` is in neither list unless `credentialEnv` names it.

## Required behavior

- An agent command gets one credential variable: the first name in `credentialEnv` that has a non-empty value.
- Claude Code gets it under its own name. Copilot CLI gets it as `COPILOT_GITHUB_TOKEN`.
- An environment must not set a variable that an agent tool reads as its credential, independent of `credentialEnv`.
- These variables are always secret names for the redactor.

## Requirements

- R1. `ContainerAgent` has a protected method `firstCredential(): [name: string, value: string]`. It returns the first name of `settings.credentialEnv` whose value in `env` is not empty, and that value.
- R2. If no variable of `credentialEnv` is set, `firstCredential()` throws the same error text as now: `Set one of these environment variables for <label>: <names>.`
- R3. `credentialValues()` is removed. No code calls it.
- R4. The default `ContainerAgent.credentials()` returns `{ [name]: value }` from `firstCredential()`. With `credentialEnv: [A, B]` and both `A` and `B` set, `ClaudeCodeAgent` gives only `A` to the agent command.
- R5. With `credentialEnv: [A, B]`, only `B` set, `ClaudeCodeAgent` gives only `B`.
- R6. `CopilotCliAgent.credentials()` returns `{ COPILOT_GITHUB_TOKEN: value }` with the value from `firstCredential()`. Its behavior does not change.
- R7. A new file `apps/factory/src/agent/credentials.ts` exports `AGENT_CREDENTIAL_VARS`: a read-only list with `CLAUDE_TOKEN_ENV` (`CLAUDE_CODE_OAUTH_TOKEN`), `ANTHROPIC_API_KEY`, and `COPILOT_TOKEN_ENV` (`COPILOT_GITHUB_TOKEN`). The names come from the constants, not from new literals, except `ANTHROPIC_API_KEY`. `claude-code.ts` exports `ANTHROPIC_KEY_ENV = 'ANTHROPIC_API_KEY'`.
- R8. `reserved` in `config.ts` is `HOME`, `PATH`, `USER`, all of `AGENT_CREDENTIAL_VARS`, `claude.credentialEnv`, and `copilot.credentialEnv`. With `claude.credentialEnv: [MY_TOKEN]`, an environment that sets `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` gives the error `must not set the variable`.
- R9. `secretEnvNames` contains all of `AGENT_CREDENTIAL_VARS`, both `credentialEnv` lists, the repository tokens, and the env secrets, without duplicates.
- R10. `config.ts` does not use `CLAUDE_TOKEN_ENV` or `COPILOT_TOKEN_ENV` directly in `reserved` or `secretEnvNames`. It uses `AGENT_CREDENTIAL_VARS`.
- R11. The comment of `ClaudeCodeAgent` (`claude-code.ts:11-14`) says that the agent gets the first set variable of `claude.credentialEnv`, under its own name. The comment of `CLAUDE_TOKEN_ENV` stays correct.
- R12. `docs/DECISIONS.md`, section "Claude Code agent", says: the `claude` command gets only the first variable of `claude.credentialEnv` that is set, with its own name; the reason (Claude Code selects its own credential when it gets two, and it can charge the API key); and that the reserved names and the secret names come from `AGENT_CREDENTIAL_VARS`.
- R13. `pnpm` lint, type check, and the unit tests pass.

## Design

```mermaid
flowchart LR
  L[AGENT_CREDENTIAL_VARS in agent/credentials.ts] --> R[reserved in config.ts]
  L --> S[secretEnvNames in config.ts]
  C[credentialEnv lists] --> R
  C --> S
  F[firstCredential in ContainerAgent] --> CC[ClaudeCodeAgent: same name]
  F --> CP[CopilotCliAgent: COPILOT_GITHUB_TOKEN]
```

- `container-agent.ts`: replace `credentialValues()` with `firstCredential()`. Loop over `settings.credentialEnv`, return the first `[name, env[name]]` with a truthy value, else throw the current error. `credentials()` returns `Object.fromEntries([this.firstCredential()])`. Keep the `credentialEnv` comment ("The first variable that is set is used."): it is now correct.
- `copilot-cli.ts`: `const [, value] = this.firstCredential(); return { [COPILOT_TOKEN_ENV]: value };`.
- `claude-code.ts`: add `ANTHROPIC_KEY_ENV`. Update the class comment (R11).
- `agent/credentials.ts`: imports the constants from `claude-code.ts` and `copilot-cli.ts` and exports `AGENT_CREDENTIAL_VARS` with a comment: "The variables that the agent tools read as their credentials. An environment must not set them, and the redactor hides their values." A separate file prevents an import cycle with `container-agent.ts`.
- `config.ts`: import `AGENT_CREDENTIAL_VARS`, use it in `reserved` and `secretEnvNames`. Remove the imports of `CLAUDE_TOKEN_ENV` and `COPILOT_TOKEN_ENV` only if no other code in the file uses them (the `credentialEnv` defaults use them, so they stay).
- The other variables that Copilot CLI reads (`GH_TOKEN`, `GITHUB_TOKEN`) are not added: an environment can need them for its own tools, and the agent gets `COPILOT_GITHUB_TOKEN` explicitly.

## Tests

- New `apps/factory/test/container-agent.test.ts` (unit, no Docker). Make a `ClaudeCodeAgent` and a `CopilotCliAgent` with a test `env` object and `{} as PromptService`. Call the protected `credentials()` through a small test subclass or a type cast.
  - Claude, `credentialEnv: [A, B]`, both set → `{ A: 'a' }` (R1, R4).
  - Claude, `[A, B]`, only `B` set; and `A` set to an empty string → `{ B: 'b' }` (R1, R5).
  - Claude, none set → throws `Set one of these environment variables for Claude Code: A, B.` (R2).
  - Copilot, `[A, B]`, both set → `{ COPILOT_GITHUB_TOKEN: 'a' }` (R6).
- `apps/factory/test/config.test.ts`:
  - With `claude.credentialEnv: [MY_TOKEN]`, an environment with `env: { CLAUDE_CODE_OAUTH_TOKEN: x }` and one with `env: { ANTHROPIC_API_KEY: x }` → `must not set the variable` (R8).
  - With default settings, `secretEnvNames` contains `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, and `COPILOT_GITHUB_TOKEN`, and has no duplicates (R9).
  - The existing tests at `config.test.ts:235-237` still pass.
- The Docker tests (`docker-agent.test.ts`, `docker-copilot.test.ts`) use one variable. They do not change.

## Out of scope

- Support for more Claude credential types (for example `ANTHROPIC_AUTH_TOKEN`) or a change of the defaults of `credentialEnv`.
- A rule that an environment must not set `GH_TOKEN` or `GITHUB_TOKEN`.
- Changes to `README.md` and `factory.example.yaml`: they already tell the "first variable" rule.
- Pipeline settings: `docs/PIPELINE.md` does not change.
