---
name: ai-factory-setup
description: Make or audit the `.ai-factory/` folder (pipeline.yaml, check.sh, prepare.sh) of any repository for AI Factory. Finds how the project is built and checked (CI, manifests, task runners), runs the commands, reads all agent instruction files (AGENTS.md, CLAUDE.md, Cursor, Copilot, Windsurf, Cline, Gemini, Junie rules) and moves the project rules that the factory agents do not read into the pipeline, shows the trade-offs, and asks the user to decide. Use when the user asks to "add .ai-factory", "prepare a repository for the factory", "write check.sh / prepare.sh / pipeline.yaml", "bootstrap the factory in <folder>", or to review an existing `.ai-factory/`.
---

# Set up `.ai-factory/` in a repository

Input: the path of the target repository. With no path, use the current folder. Ask if it is not clear.

Output in the target repository:

- `.ai-factory/pipeline.yaml`: the pipeline layer of the repository.
- `.ai-factory/check.sh`: the check after each code run.
- `.ai-factory/prepare.sh`: only when the workspace needs a preparation and one command is not sufficient.
- A report to the user: the decisions, the commands that ran and their times, the items that `factory.yaml` needs.

The source of truth for the keys is `docs/PIPELINE.md` and `apps/factory/src/pipeline/schema.ts` of AI Factory. Read `docs/PIPELINE.md` (sections "check", "prepare", "steps") before you write the files. Do not copy the default values into `pipeline.yaml`: a missing key keeps the factory default.

## What the factory does with the folder

Know these facts. They decide most of the content.

- The factory reads `.ai-factory/` only from the default branch. The agents cannot change it: a change of `.ai-factory/` or `.github/workflows/` in a task gives a blocking finding.
- `prepare` runs in `/work/repo` before each run of the steps spec, code, review, QA, baseline, and sync. It does not run before plan and triage. The limit is 60 minutes, default 15. It gets no GitHub token and no model token. It must not change a tracked file (use `npm ci`, `pnpm install --frozen-lockfile`, `uv sync --frozen`, `cargo fetch --locked`). New untracked files go to `.git/info/exclude`.
- `check` runs in `/work/repo` after each successful code run, and after a merge of the base branch (`FACTORY_STEP=sync`). The limit is 240 minutes, default 40. Exit code 0 passes. Another code gives a blocking finding with the last 200 lines of the output, and the code agent gets a fix round. The check gets no project secrets.
- The variables `FACTORY_BASE_SHA`, `FACTORY_BRANCH`, `FACTORY_ROUND`, `FACTORY_STEP`, `FACTORY_WITH` are set for both scripts. The check can write findings to `/work/out/check.json`.
- `run` is a path in `.ai-factory/` (an executable file, its `#!` line selects the interpreter, no `#!` means `sh`/dash) or one shell command with `set -e`.
- The container: Debian bookworm, git, jq, ripgrep, unzip, nc, lsof, user `agent` (not root, so no `apt-get` in `prepare`). Open internet. The image is `ai-factory-base`, or the image of the environment of the repository in `factory.yaml`. For browser tests, the environment uses `ai-factory-web`: it adds Chromium (`/usr/bin/chromium`). It has no language and no package manager: the project gets them as mise tools from `tools` of the environment (for example `node: "24"`, `pnpm: "12.18.0"`, `java: "zulu-21.54.201.0"`), on `/opt/mise`, in `PATH`. Ask the owner to add a missing tool to `tools` of the environment, not to `prepare`. A project that needs system packages, or a tool with its own installer, needs a `dockerfile` in the environment template (from `ai-factory-base`, with `USER agent` at the end): the factory builds it on the runner host. The images `agent-base` and `agent-*` are removed: do not use them. Docker in the run needs `docker: true` in the environment.
- The agent reads the project rules by itself: Claude Code reads `CLAUDE.md` (and `.claude/`). Copilot CLI reads `AGENTS.md` and the skills in `.agents/skills`, `.github/skills`, `.claude/skills`. The agent does not read other rule files unless a rule tells it to.

## Steps

### 1. Look at the repository

1. `git -C <target> rev-parse --show-toplevel`, the default branch (`git symbolic-ref refs/remotes/origin/HEAD`, else ask), `git status`.
2. If `.ai-factory/` exists: this is an audit. Read each file, run the validator (step 7), and report the problems. Change files only after the user agrees.
3. If the repository is a monorepo, find the packages and the workspace tool.

### 2. Find how the project is built and checked

Collect the commands from these sources, in this order of trust:

1. CI: `.github/workflows/*.yml`, `.gitlab-ci.yml`, `Jenkinsfile`, `azure-pipelines.yml`, `.circleci/config.yml`, `bitbucket-pipelines.yml`. The CI jobs on a pull request are the best model of the check. Note the services (databases, Docker, Testcontainers), the matrix, the tool versions, and the secrets that a job uses.
2. Task runners: `Makefile`, `justfile`, `Taskfile.yml`, `package.json` scripts, `mise.toml` tasks, `pyproject.toml` (tox, nox, hatch scripts), `build.gradle(.kts)`, `pom.xml`, `Cargo.toml`, `go.mod`, `*.csproj`.
3. Git hooks: `.pre-commit-config.yaml`, `.husky/`, `lefthook.yml`, `.lintstagedrc`.
4. Tool versions: `.nvmrc`, `.node-version`, `.tool-versions`, `mise.toml`, `rust-toolchain.toml`, `.python-version`, `.sdkmanrc`, `packageManager` in `package.json`.
5. README, CONTRIBUTING, and the instruction files of step 3.

Make a table for the user: the command, where you found it, what it checks (build, format, lint, types, unit tests, integration tests, e2e), what it needs (network, Docker, a database, a secret, a browser).

### 3. Read the agent instruction files

Find all of them (`git ls-files` and a search of the hidden folders):

- `AGENTS.md` (each folder), `CLAUDE.md`, `CLAUDE.local.md`, `.claude/` (rules, commands, skills, `settings.json`)
- `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.github/prompts/`, `.github/skills/`
- `.cursorrules`, `.cursor/rules/*.mdc`
- `.windsurfrules`, `.windsurf/rules/`
- `.clinerules` (file or folder), `.roo/rules/`
- `GEMINI.md`, `.gemini/`
- `.junie/guidelines.md`, `.aider.conf.yml`, `CONVENTIONS.md`
- `.agents/skills/`, `CONTRIBUTING.md`, `docs/adr/`, `DECISIONS.md`

Put each rule in one class:

| Class | Example | Action |
|---|---|---|
| The factory already says it | "do not push", "write tests", "run the tests", "do not print secrets", "keep the change small" | Drop it. |
| The agent reads it by itself | A rule in `CLAUDE.md` for `claude-code`, in `AGENTS.md` for `copilot-cli` | No copy. Tell the user if the agent of the repository does not read this file. |
| Only in a file that the agent does not read | A rule in `.cursor/rules/` or `.github/copilot-instructions.md` | Move it to `extraInstructions` of the step that needs it, or offer to move it to `AGENTS.md`. |
| A machine can check it | "no `console.log`", "format with prettier", "no new warnings" | Put it in `check.sh`, not in text. |
| Only for a person or for an IDE | "use the debug launch config", "ask me before ..." | Drop it. The agent runs headless and no person answers. |
| A conflict between two files | Two different test commands | Ask the user. |

Write `extraInstructions` as short imperative lines. Give each step only its rules: `spec` gets the architecture and the documents to read, `code` gets the style and the commands, `review` gets what is a blocking finding. A rule that is the same in all steps belongs in `AGENTS.md`/`CLAUDE.md`, not in three copies.

A rule that stops the agent from changing the dependencies ("Do not run npm install", "Do not change pom.xml") must also tell how to add a new dependency that the spec asks for. Reason: the spec approves the new dependency. A rule with no such exception blocks the task, and review and QA then give the same blocking finding in each fix round.

Write the exception for the build tool of the project. Use the tool version of `prepare`, so that the lock file format does not change. Tell the agent to add only the new dependency, in the style of the project (version catalog, `dependencyManagement`, a version property), and to commit the manifest and the lock file together. The next `prepare` installs the dependency from the committed files.

| Build tool | Command or change | Files to commit |
|---|---|---|
| npm | `npx --yes npm@<version> install -D <package>` (no `-D` for a runtime package) | `package.json`, `package-lock.json` |
| pnpm | `pnpm add -D <package>` | `package.json`, `pnpm-lock.yaml` |
| Yarn | `yarn add -D <package>` | `package.json`, `yarn.lock` |
| uv | `uv add --dev <package>` | `pyproject.toml`, `uv.lock` |
| Poetry | `poetry add --group dev <package>` | `pyproject.toml`, `poetry.lock` |
| Cargo | `cargo add --dev <crate>` | `Cargo.toml`, `Cargo.lock` |
| Maven | Add the dependency to `pom.xml`. Put the version where the project keeps versions. | `pom.xml` |
| Gradle | Add the dependency to the build file or to `gradle/libs.versions.toml`. With dependency locking, run `./gradlew dependencies --write-locks`. | the build file, the catalog, `gradle.lockfile` |

Also check that the check and `prepare` do not stop a new dependency. An offline flag (`mvn -o`, `gradle --offline`, `cargo --offline`) without a fetch step in `prepare` before it fails on a dependency that is not in the cache. A frozen install (`npm ci`, `cargo fetch --locked`, `uv sync --frozen`) is correct: it reads the committed lock file.

### 4. Run the commands

Run them in a clean copy, not in the work tree of the user:

```sh
SCRATCH=<your scratchpad>/factory-setup
git clone --quiet --no-hardlinks <target> "$SCRATCH/repo" && cd "$SCRATCH/repo"
```

1. Run the preparation. Then `git status --porcelain` must be empty. A changed lock file means that the command is not frozen.
2. Run each check command. Write down the time and the result.
3. The check must pass on the default branch. If a command fails there, every task fails. Tell the user, and ask: fix the project first, or leave the command out of the check.
4. If a command needs something that is not on this host (Docker, a database, a secret), do not install it. Write it in the report.

The host is not the container. Name each difference that can break a run: the OS, the architecture, the tool versions, a global tool.

### 5. Ask the user about the trade-offs

Ask only about the points where the project gives no clear answer. Use `AskUserQuestion`, at most 4 questions in one call, the recommended option first. Typical points:

| Point | Options | Trade-off |
|---|---|---|
| Size of the check | Full CI copy; fast subset (lint, types, unit tests); the tests of the changed packages only | A full check catches more, but each fix round waits for it, and `check.maxMinutes` is at most 240. |
| Warnings | Fail on a lint warning; let warnings pass | Fail: the code stays clean, but an old warning blocks each task. Fix the old warnings first. |
| Tests that need Docker or a database | `docker: true` in the environment; skip them in the check (`FACTORY_STEP`, a tag); a service in `prepare` | `docker: true` gives a privileged sidecar: only for trusted issue authors. |
| `specApproval` | `manual`, `questions`, `auto` | `manual` is the safe start. `questions` saves time when the specs are good. `auto` only for a sandbox. |
| Rules in other tool files | `extraInstructions`; move them to `AGENTS.md`/`CLAUDE.md` | `extraInstructions`: only a person changes them, the agents cannot. `AGENTS.md`: people and all agents read it, but a task can change it. |
| `prepare` | One command in `pipeline.yaml`; a script `.ai-factory/prepare.sh` | One command is easy to read. A script can branch on `FACTORY_STEP` (for example, no build for `spec`) and work with `FACTORY_WITH`. |
| Limits | The defaults; a higher `maxMinutes`/`maxCostUsd` for `code` | A big build or test suite needs more time. `pipelineLimits` of `factory.yaml` can refuse a higher value. |
| `history` | `full`; `shallow` | `shallow` is faster for a big history, but `git describe` and the tags do not work. |

Do not ask about a value that has no effect for this project.

### 6. Write the files

`check.sh`:

```sh
#!/bin/sh
# The check of this repository for AI Factory. The factory runs it in the repository root after each code run.
# A person can run it too: sh .ai-factory/check.sh
set -eu
cd "$(git rev-parse --show-toplevel)"

echo "== lint"
<command>
echo "== types"
<command>
echo "== tests"
<command>
```

- Use `#!/usr/bin/env bash` only if the script needs bash.
- Print a header before each part, so that the last 200 lines show which part failed.
- Call the tools with the frozen versions of the project (`pnpm exec`, `./gradlew`, `uv run`), not global tools.
- Do not install dependencies in the check. That is the work of `prepare`.
- Do not depend on a file that only the agent writes. `FACTORY_STEP=sync` has no agent output.
- If the check must stay stable against the task (for example, gate tests), compare `.ai-factory/` with `FACTORY_BASE_SHA` as the AI Factory repository does in its own `.ai-factory/check.sh`.

`pipeline.yaml`: `version: 1` and only the keys that differ from the defaults, with one comment line for each key that tells how to set it. The factory refuses an unknown key.

`chmod +x` for each script.

### 7. Validate

From the AI Factory repository:

```sh
apps/factory/node_modules/.bin/tsx .agents/skills/ai-factory-setup/scripts/validate.ts <target>
```

The script parses `pipeline.yaml` with the schema, merges it with `factory.defaults.yaml`, checks the limits, the script paths, the `#!` line, and the executable bit, and prints the result. Set `FACTORY_AGENT=copilot-cli` for a repository with this agent. If the AI Factory repository is not available, check the keys against `docs/PIPELINE.md` by hand.

Then run `sh -n` (and `shellcheck` if it exists) on each script, and run `check.sh` one more time in the clean copy.

### 8. Report

Tell the user:

- The files and the main decisions, with the reasons.
- The commands, their times, and the result on the default branch.
- The rules that went to `extraInstructions`, and the rules that you dropped, with the class.
- What `factory.yaml` needs for this repository: the environment image (or a `dockerfile` with the missing system packages), `docker: true`, the secrets and their environment grant, `runsOn`. Offer to write these. Do not change `factory.yaml` without consent.
- The MCP servers: if the factory owner granted servers to this repository (`repositories[].mcp` in `factory.yaml`), you can propose `steps.<step>.mcp` in `pipeline.yaml` to give a step fewer servers, for example `code: { mcp: [figma] }`. A step can only make the list smaller.
- The next step: commit `.ai-factory/` to the default branch. The factory reads it only from there.

## Rules

- Do not commit and do not push in the target repository unless the user asks.
- Do not change `AGENTS.md`, `CLAUDE.md`, or other rule files of the target repository without consent.
- Do not read or print secret values: `.env*`, `mise.local.toml`, credentials, tokens. Use only the names of the variables.
- Write the comments and `extraInstructions` in Simplified Technical English.
- Do not write a default value in `pipeline.yaml` only to show it.
