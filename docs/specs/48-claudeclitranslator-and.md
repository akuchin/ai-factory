## Summary

**Problem**
- When the factory works with Claude Code or Copilot, nothing translates the spec, so the Russian view of the review shows only English.

**Idea**
- For each translation, the factory starts one short container from the image that the coding agent already uses, with the same credentials. In the container, the agent program gets the text blocks as a JSON list and a translation prompt, and gives back the same list with Russian text. The factory checks the answer strictly. A bad block stays in English. No runner (the machine that runs the coding agents) takes part, so a translation does not wait for a machine to start.

**What the agent will do**
1. Add a helper in `apps/factory/src/translation/cli/` that runs one container with the factory's own `docker` command, with a time limit, and passes the credential by name only, so the secret is not on the command line.
2. Add the Claude Code translator and the Copilot translator in the same folder, and the prompt `apps/factory/prompts/translate.md` (translate fully, keep the glossary terms, do not change code, paths, links, or Markdown). Each one uses the model of the configured level and the cost limit, and reads the JSON answer.
3. Make the translator selection in `apps/factory/src/translation/select.ts` give the real translator for Claude Code and Copilot.
4. Add a time limit for one translation to `apps/factory/factory.defaults.yaml`, and update the translation part of `docs/DECISIONS.md`.

**Result**
- Factory with Claude Code or Copilot: review in Russian shows English → shows the Russian translation of each text block, reply, and question.

**No change**
- The simulated translator, the translation cache, the block check, the dashboard, the comments, the runners, and the English spec in Git.

**Risks and assumptions**
- The factory can start containers through its own Docker connection, and the agent image is available there.
- All blocks of a version go in one call. Copilot has only a soft cost limit, so a larger cost only writes a warning. The agent programs get no permission flags, so they cannot run commands.
- The spec changes the decision "no translator for Claude Code and Copilot yet" in `docs/DECISIONS.md`.

## Goal

The factory translates a spec version with the same agent program as the main `agent` (`claude-code` or `copilot-cli`). The translation runs in a short container from the agent image. No runner takes part.

## Current behavior

- `translatorFor()` in `apps/factory/src/translation/select.ts` gives `SimTranslator` for `simulated` and `null` for `claude-code` and `copilot-cli`. With `null`, the activity `translateSpec` skips, and the endpoint `GET /api/tasks/:id/spec/:version/translation` gives an empty map. The dashboard shows English.
- The settings `translation.level`, `translation.glossary`, and `translation.maxCostUsd` exist in `factory.defaults.yaml`, but no code uses them.
- `ContainerAgent` (`apps/factory/src/agent/container-agent.ts`) runs the CLIs only through a `Runner` and a workspace.

## Required behavior

- `agent: claude-code` gives `ClaudeCliTranslator`. `agent: copilot-cli` gives `CopilotCliTranslator`. `agent: simulated` gives `SimTranslator`, with no container.
- `translateBlocks(lang, items)` starts one container: `docker run --rm -i` with the image `claude.image` or `copilot.image`. The prompt and the JSON list go through stdin. The answer is the list with the translated text.
- `translateComment(text, from, to)` uses the same container call with one item of kind `text`, and gives the translated text.
- An answer that is not a valid list makes the call fail. The service then keeps the cache as it was (the behavior of `translation-core`). An item with a bad shape or an unknown hash is ignored, so its block stays in English.
- A container that runs longer than `translation.maxSeconds` is stopped, and the call fails.

## Requirements

- R1. `translatorFor(config, env)` gives `ClaudeCliTranslator` for `agent: claude-code`, `CopilotCliTranslator` for `agent: copilot-cli`, and `SimTranslator` for `agent: simulated`.
- R2. The translator runs `docker run --rm -i --init --pull=missing --name factory-translate-<random>` with the image of the settings of the agent. It starts no runner and calls no `Runner` method.
- R3. The credential goes as `--env NAME` with no value in the arguments. The value is in the environment of the `docker` process only. The credential is the first set variable of `claude.credentialEnv`, or for Copilot the first set variable of `copilot.credentialEnv` under the name `COPILOT_GITHUB_TOKEN`. If no variable is set, the call fails with the error text of `ContainerAgent.firstCredential()`. No error text and no log line contains a credential value.
- R4. The Claude command is `claude -p --output-format json --model <claude.models[translation.level]> --max-budget-usd <translation.maxCostUsd>`, with the attribution settings off. It has no `--dangerously-skip-permissions`.
- R5. The Copilot command is `copilot --output-format json --no-ask-user --no-auto-update --disable-builtin-mcps --disable-client-telemetry --secret-env-vars COPILOT_GITHUB_TOKEN --max-ai-credits <aiCreditsFor(translation.maxCostUsd)> --model <copilot.models[translation.level]>`. It has no `--yolo`.
- R6. When the model of the level is empty, the command has no `--model`.
- R7. stdin contains the prompt of `apps/factory/prompts/translate.md`, the target language, the terms of `translation.glossary`, and the JSON list `[{hash, kind, text}]`. Code and Mermaid blocks are not in the list (the service already removes them).
- R8. The prompt tells: translate the technical text fully; keep an English term only when Russian has no stable term; keep each glossary term in English; do not change `inline code`, code, paths, identifiers, links, or the Markdown markup; for a comment, translate between the two given languages with the same rules; answer only with the JSON list `[{hash, text}]`.
- R9. Claude: the factory reads the one JSON object of stdout. `is_error: true`, or no string `result`, makes the call fail. The answer text is `result`. The cost is `total_cost_usd`.
- R10. Copilot: the factory reads the JSON lines of stdout with `CopilotStreamParser`. The answer text is the text of the last assistant message. The cost is `usage().costUsd` of the parser. A cost above `translation.maxCostUsd` writes a warning log line. The result is still used.
- R11. The answer text is a JSON array, or one JSON array in one fenced block (` ```json ... ``` `) with no other text. Other text makes the call fail with the error "The translator answer is not a JSON list."
- R12. In the array, an element is used only when it is an object with a string `hash` that was sent and a string `text`. A second element with the same hash is ignored. The other elements are ignored. The missing hashes stay untranslated.
- R13. `translateComment()` fails when the answer has no valid element for its one item.
- R14. A non-zero exit code fails the call with the exit code and the last 5 lines of stderr. A timeout after `translation.maxSeconds` stops the container with `docker rm -f <name>` and fails the call. An abort of the caller also stops the container.
- R15. `translation.maxSeconds` is a new setting in `apps/factory/factory.defaults.yaml` and in the schema of `apps/factory/src/config.ts` (a positive integer). The code has no default value.
- R16. The `model` of the translator (in the cache) is `claude-code:<model>` or `copilot-cli:<model>`, or only the agent id when the model is empty.
- R17. `docs/DECISIONS.md`, "Spec translation": the CLI translators, the container, the stdin input, the strict parse, the cost limits, and `translation.maxSeconds` are recorded. The text "no translator for `claude-code` and `copilot-cli` yet" is removed.

## Design

```mermaid
sequenceDiagram
    participant S as translateVersion
    participant T as ClaudeCliTranslator / CopilotCliTranslator
    participant D as docker CLI of the factory
    participant C as container (agent image)
    S->>T: translateBlocks(lang, missing items)
    T->>D: docker run --rm -i --env NAME image cli args
    T->>D: stdin: prompt + glossary + JSON list
    D->>C: start the CLI
    C-->>D: stdout: JSON result
    D-->>T: exit code, stdout, stderr
    T->>T: parse strictly, keep only valid items
    T-->>S: list of hash and text
    S->>S: block check, save to the cache
```

Files:

- `apps/factory/src/translation/cli/docker-once.ts`: `runOnce(args, { stdin, env, maxSeconds, signal })` spawns `docker` and gives `{ exitCode, stdout, stderrTail }`. It uses `spawn` as `DockerRunner.call()` does. `execWithTimeout()` is not used, because it needs a `Runner` and a `Workspace`. The time limit and the abort follow the same rules as `execWithTimeout()`. The `docker` process gets `process.env` plus the credential. The factory uses `DOCKER_HOST` of its own environment, if it is set.
- `apps/factory/src/translation/cli/base.ts`: the abstract class `CliTranslator implements Translator`. It holds the settings (`AgentSettings`, `translation`), builds stdin, calls `runOnce()`, and applies R11 to R14. The subclasses give `command(model)`, `credentials()`, and `answer(stdout): { text, costUsd }`. The credential selection reuses the rules of `ContainerAgent.firstCredential()`: move it to a function in `apps/factory/src/agent/credentials.ts`, and make `ContainerAgent` call that function.
- `apps/factory/src/translation/cli/claude.ts` and `copilot.ts`: R4, R5, R9, R10. They import `CLAUDE_TOKEN_ENV`, `COPILOT_TOKEN_ENV`, `aiCreditsFor`, and `CopilotStreamParser` from `apps/factory/src/agent/`.
- `apps/factory/prompts/translate.md`: the prompt. The factory reads it from `FACTORY_PROMPTS_DIR` at the start. It is not a part of `PromptService`, because a repository must not change it.
- `apps/factory/src/translation/select.ts`: `translatorFor(config, env = process.env)` with `Pick<Config, 'agent' | 'claude' | 'copilot' | 'translation'>`. `main.ts` already passes `config`.
- The stdin input:

```text
<the text of translate.md>

Target language: ru
Glossary (keep in English): pull request, workflow, runner, ...

Input:
[{"hash":"a1b2","kind":"paragraph","text":"The factory ..."}]
```

The workflow, the activity, the endpoint, and the cache do not change.

## Tests

The tests use a fake `docker` script in a temporary folder at the start of `PATH`. The script writes its arguments and stdin to files, prints a fixed stdout, and exits with a fixed code. They need no Docker and no image.

- T1 (R1): `translatorFor()` gives the three classes for the three agents.
- T2 (R2, R3, R4, R6, R16): Claude command line: `run --rm -i`, the image, `--env CLAUDE_CODE_OAUTH_TOKEN` with no value, the model of `light`, `--max-budget-usd`, no `--dangerously-skip-permissions`. The fake script sees the token in its environment. The `model` value. An empty model gives no `--model`.
- T3 (R3, R5): Copilot command line: `--env COPILOT_GITHUB_TOKEN`, `--max-ai-credits`, the model, no `--yolo`. A token from a second variable of `credentialEnv` goes as `COPILOT_GITHUB_TOKEN`.
- T4 (R3): no credential variable set: the call fails before `docker` starts.
- T5 (R7): stdin has the prompt, the glossary terms, and the JSON list.
- T6 (R9, R11, R12): a valid Claude answer gives the translations. A fenced answer is accepted. An unknown hash, a duplicate hash, and an element with a number `text` are ignored.
- T7 (R11): an answer with text before the array fails the call. `is_error: true` fails the call.
- T8 (R10): a Copilot JSON-lines answer gives the text of the last assistant message. A cost above the limit writes a warning and keeps the result.
- T9 (R13): `translateComment()` gives the text, and fails with an empty array.
- T10 (R14): a non-zero exit fails with the stderr tail. A fake script that sleeps longer than `maxSeconds` fails the call, and the fake script gets `rm -f <name>`. The error text does not contain the token value.
- T11 (R12, with `translateVersion()`): an answer for 2 of 3 items saves 2 translations, and the third is not in the cache.
- T12 (R15): `config-defaults.test.ts` and `config.test.ts` accept `translation.maxSeconds` and reject a missing or a negative value.

## Out of scope

- The dashboard switch (story `review-ru-switch`) and the comment flow (story `comment-translation`).
- A split of a large version into more than one call, and a cumulative cost stop across calls.
- One container for two requests at the same time (the activity and the endpoint can translate the same version at the same time).
- A translator for the agent of a repository that differs from the main `agent`.
- A translation through a runner (rejected in `docs/ALTERNATIVES.md`).
