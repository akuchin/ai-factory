# AI Factory: prompts

The factory makes the prompt of each agent run from the files in `apps/factory/prompts/`.
The files contain the text. The code puts the parts in order and selects the parts for the role.

## Parts of the prompt

`PromptService.render()` in `apps/factory/src/prompts/service.ts` puts the parts in this order:

| Part | File | When |
|---|---|---|
| Common rules | `common.md` | Always. |
| Role text | `role/<role>.md` | If the step has no `instructions`. Else the `instructions` text. |
| Input files | `inputs.yaml` | Always. Only the files of the run. |
| Other repositories | `with.md` | If the task has more repositories. |
| Contract | `contract/spec.md`, `contract/code.md`, `contract/check.md`, `contract/triage.md`, `contract/plan.md` | Always. Review and QA use `check`. |
| Notes | `notes.md` | The spec step, the code step, and the plan step. |
| Project rules | No file | If the step has `extraInstructions`. |

The role files are the only part that a project can replace. The other files are the contract of the factory.

## Templates

A template file is a Markdown file with a YAML front matter. Then the Mustache text follows.

- `description`: what the file contains.
- `vars`: the variables that the text uses. Do not add the fields of a list item, for example `path` in `{{#with}}`.

The factory compares `vars` with the text. A missing name or a name that the text does not use stops the start.

A template is flat text. It can only do these things:

- Insert a value: `{{branch}}`. The factory does not escape HTML characters.
- Show one or more lines if a flag is true: `{{#hasCheck}}...{{/hasCheck}}`.
- Repeat lines for each item of a list: `{{#with}}...{{/with}}`.

The factory examines all templates when it starts. These things stop the start:

- A file with no front matter, or with a wrong `vars` list.
- A variable that is not in the catalog. A name with a dot.
- A section in a section.
- An inverted section (`{{^name}}`), a partial (`{{> name}}`), or a change of the tag delimiters.

If a template needs a new condition, add a flag to `PromptVars` and calculate it in `toVars()`.
For example, `isFixRound` is `round > 0`.

Example:

```markdown
---
description: The contract of the code step.
vars: [branch, defaultBranch, hasCheck]
---
You are on the branch {{branch}}. The base branch is origin/{{defaultBranch}}.
{{#hasCheck}}
- Before the end of your work, run: /work/in/check.sh.
{{/hasCheck}}
```

## Input files

`inputs.yaml` gives the text of each file that the factory puts in `/work/in` for the agent.
The prompt lists only the files of the run, in the order of `inputs.yaml`.

- `files`: the file name and its text. A file can have a different text for a role. Then give `default` and the roles.
- `secrets`: the line of the project secrets. The prompt has it only if the step gets secrets.
- `mcp`: the line of the MCP servers of the step. The prompt has it only if the step has MCP servers. It can use `{{mcpList}}`.

The three keys are necessary. The factory rejects another key.

A text can insert a variable of the catalog, with the same rules as a template.

The container agent makes the list of the files from the files that it copies to `/work/in`.
The files that only the factory scripts use are not in the list, for example `setup.sh`.
A file with no text in `inputs.yaml` stops the run. A test makes sure that each file of the agent has a text.

## Translation prompt

`translate.md` is the prompt of the translator of the [review languages](CONFIGURATION.md#review-languages). It is plain text with no front matter. The translator of the agent CLI (`apps/factory/src/translation/cli/base.ts`) reads it for each translation and adds the target language, the glossary, and the items. The template checks at the start do not examine this file, and a template variable in it stays as it is.

## Output files

`AGENT_OUTPUTS` in `apps/factory/src/agent/contract.ts` (made from `ROLE_CONTRACTS`) lists the files in `/work/out` that the agent writes and the factory reads, for each role.
Tests in `test/prompts.test.ts` make sure of two things:

- The prompt of each role names each output file of the role.
- Each read of a file in `/work/out` in `container-agent.ts`, in `contract.ts`, and in the files of `apps/factory/src/temporal/` is in `AGENT_OUTPUTS` or in `SCRIPT_OUTPUTS`.

When you add an output file, add it to `AGENT_OUTPUTS` and describe it in the contract of the role.

## Project text

`instructions` and `extraInstructions` in `.ai-factory/pipeline.yaml` are plain text, not templates.
The factory inserts them with no change. A `{{name}}` in them stays as it is.

## Variables

The catalog is `PromptVars` in `apps/factory/src/prompts/vars.ts`. A test compares this table with the catalog.
To add a variable, add it to `PromptVars` and `toVars()`, then update this table.

| Variable | Description |
| --- | --- |
| `branch` | The task branch, for example factory/7-add-login. |
| `defaultBranch` | The base branch of the main repository, without "origin/". |
| `round` | The fix round. 0 is the first code run. |
| `isFixRound` | True if round is more than 0. |
| `isQa` | True for the QA step. The review step and the QA step have the same contract file. |
| `hasScreenshots` | Code step and QA step: screenshots are on (screenshots.maxCount is not 0). |
| `hasCheck` | /work/in/check.sh is available: the check of the project. |
| `hasComments` | Spec step: /work/in/comments.json is available: the open review comments. |
| `hasPrReview` | /work/in/pr-review.json is available: the "Request changes" review of the PR. |
| `hasCiFailures` | /work/in/ci-failures.md is available: the failed CI checks of the PR. |
| `hasPrTests` | QA step: /work/in/pr-tests.json is available: the tests that the reviewer of the PR asked for. |
| `hasSpecBase` | Spec step: the base branch moved after the last spec version. |
| `specBaseShort` | Spec step: the first 12 characters of the commit of the last spec version. Empty if hasSpecBase is false. |
| `secretList` | The paths and the variable names of the project secrets, separated by ", ". Never the values. |
| `mcpList` | The MCP servers of the step as "name (tool, tool)" or "name (all tools)", separated by ", ". |
| `selectsRepos` | Spec step and plan step with withSelection "spec": the agent writes out/repos.json. |
| `asksRepos` | Code, review, QA, and triage step with withSelection "spec" and a missing repository: the agent may ask. |
| `missingWith` | The more repositories that are not in this run. Each item has repo, path, and description. |
| `hasWith` | The task has more repositories. |
| `isSplitCheck` | Plan step: the task is not an epic yet. One story keeps it a task, more stories make it an epic. |
| `isMergeRound` | Code step: a conflict round. The branch has a merge conflict with the base branch, and the agent merges it first. |
| `commitPrefix` | The task prefix that each commit message must start with. With no pattern: the issue key for a Jira task, and empty for a GitHub task. |
| `isShallow` | The history of the repositories is shallow (pipeline setting history: shallow). |
| `shallowRoot` | The first 7 characters of the oldest commit of the first shallow repository. Empty if isShallow is false. |
| `with` | The more repositories of the task. Each item has repo, path, defaultBranch, and description. |

## Versions

The version of a file is the first 12 characters of the SHA-256 hash of the file.
The run log shows the ID and the version of each file in the line "Prompt (...)".
For example: `contract/code@3f9a01b2c4d5`.

## Sources

`PromptSource` gives the files. `FilePromptSource` reads `apps/factory/prompts/`. It is the only source now.

- The common rules, the input texts, and the contracts always come from the files of the factory.
- The role files can come from a different source later, for example LangSmith.
- A different source must give a fixed version, not "latest".
- If a source is not available, the start of the factory stops. The factory does not use the files in place of the source.

## Change a prompt

1. Change the file in `apps/factory/prompts/`.
2. Run `pnpm --filter @ai-factory/factory test`. The snapshot tests in `test/prompts.test.ts` fail.
3. Examine the snapshot diff. Then update the snapshots with `pnpm --filter @ai-factory/factory exec vitest run -u test/prompts.test.ts`.
