# AI Factory: prompts

The factory makes the prompt of each agent run from template files in `apps/factory/prompts/`.
The templates use the Mustache format. The code gives the values of the variables.

## Files

| File | Content |
|---|---|
| `run.mustache` | The order of the parts. It inserts the other files as partials. |
| `common.mustache` | The folders and the rules for all roles. |
| `inputs.mustache` | The list of the input files in `/work/in` and of the project secrets. |
| `contract/spec.mustache` | The result files of the spec step. |
| `contract/code.mustache` | The branch, the commit rules, and the check of the code step. |
| `contract/check.mustache` | The findings format of the review step and the QA step. |
| `with.mustache` | The other repositories of the task. |
| `notes.mustache` | The notes file of the spec step and the code step. |
| `role/<role>.mustache` | The default role text. `instructions` in `.ai-factory/pipeline.yaml` replaces it. |

The role files are the only part that a project can replace. The other files are the contract of the factory.

## Format of a template file

A template file has the extension `.mustache`. The IDE then shows the Mustache syntax. JetBrains IDEs use the bundled Handlebars/Mustache plugin.

The file starts with a Mustache comment that tells what the file contains. The comment is necessary. It is not in the prompt.

```mustache
{{! The contract of the code step. }}
You are on the branch {{branch}}. The base branch is origin/{{defaultBranch}}.
{{#hasCheck}}
- Before the end of your work, run: sh /work/in/check.sh.
{{/hasCheck}}
```

## Rules for the templates

- Use only the variables of the catalog below. A name with a dot is not permitted.
- Use `{{name}}` to insert a value. The factory does not escape HTML characters.
- Use `{{#flag}}...{{/flag}}` to show lines, and `{{^flag}}...{{/flag}}` to hide them.
- Use `{{#with}}...{{/with}}` to repeat lines for each item of a list.
- Only `run.mustache` can use partials (`{{> name}}`), `roleText`, and `extraInstructions`.
- Do not change the tag delimiters.
- Put the logic in `toVars()` in `apps/factory/src/prompts/vars.ts`, not in a template. For example, `isFixRound` is `round > 0`.
- The factory removes repeated empty lines. A hidden section can leave its empty lines.

The factory examines all templates when it starts. A name that is not in the catalog stops the start.

## Project text

`instructions` and `extraInstructions` in `.ai-factory/pipeline.yaml` are plain text, not templates.
The factory inserts them with no change. A `{{name}}` in them stays as it is.

## Variables

The catalog is `PromptVars` in `apps/factory/src/prompts/vars.ts`. A test compares this table with the catalog.
To add a variable, add it to `PromptVars` and `toVars()`, then update this table.

| Variable | Description |
| --- | --- |
| `role` | The role of the step. |
| `isSpec` | True for the spec step. |
| `isCode` | True for the code step. |
| `isQa` | True for the QA step. |
| `isCheckRole` | True for the review step and the QA step. |
| `branch` | The task branch, for example factory/7-add-login. |
| `defaultBranch` | The base branch of the main repository, without "origin/". |
| `round` | The fix round. 0 is the first code run. |
| `isFixRound` | True if round is more than 0. |
| `hasSpec` | /work/in/spec.md is available: the last spec version (spec step) or the approved spec. |
| `hasNotes` | /work/in/notes.md is available: the notes of the earlier runs. |
| `writesNotes` | The step writes /work/out/notes.md: the spec step and the code step. |
| `hasFindings` | /work/in/findings.json is available: the blocking findings of the last round. |
| `comments` | Spec step: the number of open review comments in /work/in/comments.json. |
| `hasComments` | Spec step: comments is more than 0. |
| `hasProblem` | Spec step: /work/in/problem.md is available: a problem report of the code step. |
| `hasSpecBase` | Spec step: the base branch moved after the last spec version. |
| `specBaseShort` | Spec step: the first 12 characters of the commit of the last spec version. Empty if hasSpecBase is false. |
| `hasInstruction` | Code step: /work/in/instruction.md is available: an instruction of a person. |
| `hasCheck` | /work/in/check.sh is available: the check of the project. |
| `hasPrepare` | The factory ran /work/in/prepare.sh before the run. |
| `hasSecrets` | The step gets project secrets. |
| `secretList` | The paths and the variable names of the project secrets, separated by ", ". Never the values. |
| `hasWith` | The task has more repositories. |
| `with` | The more repositories of the task. Each item has repo, path, and defaultBranch. |
| `roleText` | Only in run.md. The role file, or the "instructions" of the project. Inserted as plain text. |
| `extraInstructions` | Only in run.md. The "extraInstructions" of the project, or empty. Inserted as plain text. |

## Versions

The version of a template is the first 12 characters of the SHA-256 hash of its file.
The run log shows the ID and the version of each template in the line "Prompt (...)".
For example: `contract/code@3f9a01b2c4d5`.

## Sources

`PromptSource` gives the templates. `FilePromptSource` reads `apps/factory/prompts/`. It is the only source now.

- The run file, the shared parts, and the contracts always come from the files of the factory.
- The role files can come from a different source later, for example LangSmith.
- A different source must give a fixed version, not "latest".
- If a source is not available, the start of the factory stops. The factory does not use the files in place of the source.

## Change a prompt

1. Change the file in `apps/factory/prompts/`.
2. Run `pnpm --filter @ai-factory/factory test`. The snapshot tests in `test/prompts.test.ts` fail.
3. Examine the snapshot diff. Then update the snapshots with `pnpm --filter @ai-factory/factory exec vitest run -u test/prompts.test.ts`.
