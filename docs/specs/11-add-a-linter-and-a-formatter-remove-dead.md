## Summary

**Problem**
- The code has no linter and no formatter: the style differs from file to file, some lines have more than 300 characters, and some code is not used.

**Idea**
- We add Biome, one tool that formats and lints TypeScript, JSON, and Vue files from one settings file, with the style that the code already has and a line width of 120. We format all code once, in a separate commit, so that the real changes are easy to read, and we remove the unused code. The behavior does not change.

**What the agent will do**
1. Add Biome, its settings file `biome.json`, and `lint` and `format` commands to the root `package.json`, so that all packages use the same rules.
2. Format all code with the new command, in one commit that has only the formatter output.
3. Remove the unused board column list (`packages/shared/src/states.ts`), the unused runner lookup (`apps/factory/src/runner/pool.ts`), the duplicate import and the repeated text encoders in `apps/factory/src`, and fix the lint errors.
4. Record Biome in `docs/DECISIONS.md` and the rejected Prettier with ESLint in `docs/ALTERNATIVES.md`.

**Result**
- No style check, long lines → `pnpm lint` checks all packages and passes; `pnpm format` gives the same format for all.

**No change**
- The factory check script in `.ai-factory/` does not run the linter (only a person changes that folder). The dashboard board, the task states, and the pipeline settings do not change.

**Risks and assumptions**
- The format commit touches most files, so open branches can get merge conflicts.

## Goal

Give the repository one formatter and one linter with one command for each. Remove the dead code that the issue lists. Keep the behavior the same.

## Current behavior

- The root `package.json` has the scripts `typecheck` and `test`. There is no `lint` or `format` script, and no linter or formatter in the dependencies.
- In `apps/*/src` and `packages/*/src`, 91 lines are longer than 140 characters. `apps/factory/src/agent/simulated.ts:104` has 377 characters.
- The code already uses 2 spaces, single quotes, semicolons, and trailing commas in lists that have more than one line.
- No `eslint-disable` comments remain in `apps/` or `packages/` (the issue counted 4; they were removed before this task).
- `packages/shared/src/states.ts` exports `BOARD_COLUMNS` and the type `BoardColumn`. `TaskStateInfo` has a `column` field. No code reads them. `apps/dashboard/src/.../BoardView.vue` has its own `LANES`, `STAGES`, and `ATTENTION`.
- `RunnerPool.byName` in `apps/factory/src/runner/pool.ts` has no caller.
- `apps/factory/src/temporal/activities.ts` imports from `@ai-factory/shared` two times: one long import at line 5 and `import { splitBlocks } from '@ai-factory/shared'` at line 35.
- `apps/factory/src` has inline `new TextDecoder()` / `new TextEncoder()` calls in `runner/docker.ts` (7), `secrets.ts` (2), `agent/copilot-cli.ts` (1), and `temporal/activities.ts` (3). Only `activities.ts` already has a module constant `dec`. `agent/container-agent.ts`, `agent/simulated.ts`, and `runner/tar.ts` have `enc` and `dec` at the top.
- `.ai-factory/check.sh` runs the gate tests, `pnpm -r typecheck`, and `pnpm -r test`. It does not run a linter.

## Required behavior

- `pnpm lint` runs the Biome check (lint and format check) on the repository and exits with code 0 when there are no errors.
- `pnpm format` writes the Biome format to all files in its scope.
- The code is formatted. The dead code is removed. The type check and the tests pass as before.

## Requirements

- R1. The root `package.json` has `@biomejs/biome` in `devDependencies` with an exact version (no `^` or `~`), Biome 2.x. `pnpm-lock.yaml` is updated.
- R2. The root `package.json` has the scripts `"lint": "biome check ."` and `"format": "biome format --write ."`.
- R3. A file `biome.json` in the repository root sets: line width 120, indent with 2 spaces, single quotes in JavaScript and TypeScript, semicolons always, trailing commas `all`, line ending LF.
- R4. `biome.json` sets the rule `style/noNonNullAssertion` to `warn`. The other lint rules are the Biome recommended set, with only the exceptions of R5 and R6.
- R5. `biome.json` excludes these paths from lint and format: `.ai-factory/`, `.github/`, `node_modules/`, `dist/`, `pnpm-lock.yaml`. It uses the `.gitignore` file (`vcs.useIgnoreFile: true`). After the change, `git diff master -- .ai-factory .github` is empty.
- R6. For `**/*.vue` files, `biome.json` turns off the rules that give false results because Biome does not see the template: `correctness/noUnusedVariables`, `correctness/noUnusedImports`, `style/useConst`, `style/useImportType`. If the agent turns off another recommended rule, `docs/DECISIONS.md` lists the rule and the reason.
- R7. `pnpm lint` exits with code 0 and prints no errors. Warnings (for example from `noNonNullAssertion`) are permitted.
- R8. After `pnpm format`, `git status --porcelain` is empty (the committed code is already formatted).
- R9. No line in a `.ts` or `.vue` file under `apps/*/src` or `packages/*/src` is longer than 120 characters. The agent splits long string literals (for example `apps/factory/src/agent/simulated.ts:104`) into shorter parts. The text value of each string stays the same.
- R10. The format commit contains only the output of `pnpm format` (and no hand changes). The Biome settings come in a commit before it. The dead code removal, the lint fixes, and the documents come in commits after it.
- R11. `packages/shared/src/states.ts` has no `BOARD_COLUMNS`, no `BoardColumn`, and `TaskStateInfo` has no `column` field. `grep -rn "BOARD_COLUMNS\|BoardColumn" apps packages --exclude-dir=node_modules` finds nothing.
- R12. `RunnerPool` has no `byName` method.
- R13. `apps/factory/src/temporal/activities.ts` has one import from `@ai-factory/shared`, which includes `splitBlocks`.
- R14. In `apps/factory/src`, each `new TextDecoder()` and `new TextEncoder()` is in a module-level line `const dec = new TextDecoder();` or `const enc = new TextEncoder();`, at most one of each for each file. The inline calls use `dec` / `enc`.
- R15. `pnpm -r typecheck`, `pnpm -r test`, and `pnpm build` pass.
- R16. `docs/DECISIONS.md` has a new section "Linter and formatter" with the selected tool, the main settings (line width 120, `noNonNullAssertion` as a warning, the Vue exceptions), the commands, and the fact that `.ai-factory/check.sh` does not run the linter yet.
- R17. `docs/ALTERNATIVES.md` has a new section "Linter and formatter" with Prettier + ESLint (with `eslint-plugin-vue`) and the reason that it was not selected.
- R18. `README.md` tells about `pnpm lint` and `pnpm format` in one or two lines.

## Design

### Tool

Biome is one dependency and one settings file. It formats and lints. It is fast and needs no plugins for TypeScript. Prettier + ESLint needs two tools, a set of plugins (`typescript-eslint`, `eslint-plugin-vue`, `eslint-config-prettier`), and settings that must agree. ESLint with `eslint-plugin-vue` also checks Vue templates; Biome does not. The project has few Vue files and the type check (`vue-tsc`) already examines the templates, so this loss is small.

### Settings (sketch)

```json
{
  "$schema": "https://biomejs.dev/schemas/<version>/schema.json",
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "files": { "includes": ["**", "!.ai-factory/**", "!.github/**", "!**/dist/**", "!pnpm-lock.yaml"] },
  "formatter": { "indentStyle": "space", "indentWidth": 2, "lineWidth": 120, "lineEnding": "lf" },
  "javascript": { "formatter": { "quoteStyle": "single", "semicolons": "always", "trailingCommas": "all" } },
  "assist": { "actions": { "source": { "organizeImports": "off" } } },
  "linter": { "rules": { "recommended": true, "style": { "noNonNullAssertion": "warn" } } },
  "overrides": [
    {
      "includes": ["**/*.vue"],
      "linter": { "rules": {
        "correctness": { "noUnusedVariables": "off", "noUnusedImports": "off" },
        "style": { "useConst": "off", "useImportType": "off" }
      } }
    }
  ]
}
```

The agent adapts the keys to the installed Biome version (the schema must accept them). The import sort is off, so that the format commit does not reorder imports. A later task can turn it on.

### Commit sequence

```mermaid
flowchart LR
  A[Add Biome, biome.json, scripts] --> B[pnpm format: format only]
  B --> C[Remove dead code, fix lint errors, split long strings]
  C --> D[Docs: DECISIONS, ALTERNATIVES, README]
```

### Dead code

- `states.ts`: remove `BOARD_COLUMNS`, `BoardColumn`, the `column` field, and its doc comment, and the `column:` values in `TASK_STATE_INFO`. Keep `label`, `title`, `final`. The dashboard keeps its own lanes. This is less risk than a change of the board to use the shared list.
- `pool.ts`: remove `byName`.
- `activities.ts`: add `splitBlocks` to the import at line 5 and remove line 35.
- Encoder and decoder: add `const dec` / `const enc` at the top of `runner/docker.ts`, `secrets.ts`, `agent/copilot-cli.ts`; add `const enc` to `temporal/activities.ts`. Replace the inline calls. The test files are out of scope.

### Lint errors

The agent fixes each error that the recommended rules report in the code. A fix must not change behavior. If a rule reports many results that are not real problems, the agent can turn the rule off in `biome.json` and record it (R6).

## Tests

- Run `pnpm lint`: exit code 0, no errors (R7).
- Run `pnpm format`, then `git status --porcelain`: empty (R8).
- Run `awk 'length>120' $(git ls-files 'apps/*/src/**' 'packages/*/src/**' | grep -E '\.(ts|vue)$') | wc -l`: 0 (R9).
- Run `git diff master --stat -- .ai-factory .github`: empty (R5).
- Run the greps of R11, R12, R13, and `grep -rn "new Text\(De\|En\)coder()" apps/factory/src | grep -v "^[^:]*:[0-9]*:const \(dec\|enc\) = "`: empty (R14).
- Run `pnpm -r typecheck`, `pnpm -r test`, `pnpm build` (R15).
- Run `git log --stat` on the task branch: one commit has only formatter changes and comes after the commit with `biome.json` (R10).
- No new unit tests: the change has no new behavior.

## Out of scope

- A lint step in `.ai-factory/check.sh` or in the GitHub workflows. Only a person can change these folders. The DECISIONS entry tells this.
- Removal of the non-null assertions (`!`). The rule only warns.
- Lint of the Vue templates, of Markdown, of shell scripts, and of YAML files.
- A `.git-blame-ignore-revs` file for the format commit: the commit hash changes when the PR is merged.
- The test files: they are formatted and linted, but their inline encoders stay.
- A pre-commit hook or an editor config.
