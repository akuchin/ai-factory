## Summary

**Problem**
- To test the main cases of the factory with the simulated agent (a simple task, an epic, a spec with questions, a review that asks for changes, a PR review), a person writes each test issue by hand and must know the format of the simulation block.

**Idea**
- A file in the repository keeps a catalog of named test cases ("scenarios"). Each one has a title, a short description, and the simulation block that the simulated agent already reads.
- One command reads the catalog and creates a GitHub issue for each selected scenario. It uses the GitHub command-line tool with the account of the person, so the factory token gets no write use. A "dry run" mode only prints the issues.

**What the agent will do**
1. Add the catalog `apps/factory/sim-scenarios.yaml` with the ten scenarios of the issue, so the main cases are in one place.
2. Add the script `apps/factory/scripts/sim-seed.ts` that reads and checks the catalog, builds the issue title and body, and calls the GitHub command-line tool, or prints the issues in the dry run.
3. Add the command `sim:seed` to the root and the factory `package.json`, and include the scripts folder in the factory type check.
4. Add tests for the catalog, the arguments, and the dry run.
5. Add a `sim:seed` section to `README.md` and a decision to `docs/DECISIONS.md` that tells why the command uses the account of the person.

**Result**
- Before: a person writes each test issue by hand. After: one command creates all test issues (or only the named ones) with the test label of the local factory.

**No change**
- The simulated agent, the parser of the simulation block, the workflows, the factory settings, and the dashboard. The tests for each result of each step (other story).

**Risks and assumptions**
- The label must already exist in the repository; the command does not create it. The local test factory already uses this label.
- The command needs the GitHub command-line tool on the computer of the person and a login. The dry run needs neither.
- A failed creation stops the command; the issues that it created before stay.

## Goal

A person creates the test issues for the main simulation cases with one command, and a test keeps the catalog valid against the parser of the simulation block.

## Current behavior

- `apps/factory/src/agent/sim-script.ts` (merged story `sim-script`) parses one fenced `sim` block and the old `sim:<name>` markers. It exports `parseSimScript(text)`, `simOutcome()`, and `formatSimScript()`.
- `README.md` (section before "Move the factory to another host") tells the block format and the short forms.
- No catalog of scenarios exists. A person writes each test issue by hand.
- `apps/factory/scripts/` has only the shell scripts of the agent container (`setup.sh`, `prepare-run.sh`, `finish.sh`, `lib.sh`). `container-agent.ts` reads them by name. `apps/factory/tsconfig.json` includes only `src` and `test`.
- `docs/DECISIONS.md` "Local test factory next to the server" tells that the local factory uses the label `factory-dev`.

## Required behavior

- `pnpm sim:seed --repo <owner/repo> [--label <label>] [--dry-run] [scenario...]` works from the repository root and from `apps/factory`.
- With no scenario name, the command uses all scenarios of the catalog, in the catalog order. With names, it uses only these, in the given order.
- Each issue has the title `sim: <title>`, the label (default `factory-dev`), and the body: the description, one empty line, and a fenced `sim` block with the script of the scenario.
- `--dry-run` prints each issue and creates nothing. It does not call `gh`.
- With no `--dry-run`, the command runs `gh issue create --repo <repo> --title <title> --label <label> --body-file -` once for each issue, with the body on the standard input. It prints the URL that `gh` returns.
- Each argument error stops the command before it creates an issue, with exit code 1 and a clear message.

## Requirements

- R1. `apps/factory/sim-scenarios.yaml` has exactly the scenarios `simple`, `epic`, `spec-questions`, `review-rework`, `review-loop`, `epic-rework`, `pr-review-code`, `pr-review-spec`, `pr-review-reply`, `flaky`. Each has `name`, `title`, `description`, and `sim` (the lines of the block, a non-empty string).
- R2. The scenarios have these scripts:
  - `simple`: `plan: task`, `spec: ok`, `code: ok`, `review: approve`.
  - `epic`: `plan: epic`.
  - `spec-questions`: `spec: [questions, ok]`.
  - `review-rework`: `review: [changes, approve]`.
  - `review-loop`: `review: [changes]`.
  - `epic-rework`: `plan: epic`, `review: [changes, approve]`.
  - `pr-review-code`: `pr: prreview`. `pr-review-spec`: `pr: prspec`. `pr-review-reply`: `pr: prreply`.
  - `flaky`: `spec: [fail, ok]`, `code: [fail, ok]`, `check: [fail, ok]`.
- R3. The script loads the catalog with the `yaml` package and checks it with a zod schema. An unknown field, a missing field, or a duplicate name is an error with the scenario name.
- R4. For each scenario, `parseSimScript()` of the issue body gives `ok: true`, and its script is equal to the script of the `sim` block alone. So a description has no old `sim:<name>` marker by accident.
- R5. The scenario names are unique (a test checks this).
- R6. `--repo` is required and must have the form `owner/repo`. Else the command exits with code 1 and a message.
- R7. An unknown scenario name gives exit code 1 and a message with the unknown name and the list of known names. The command creates no issue.
- R8. An unknown option gives exit code 1 and the usage text. A lone `--` (from `pnpm`) is ignored.
- R9. `pnpm sim:seed --dry-run --repo o/r` prints one issue for each scenario of the catalog: the title, the label, and the body. It does not start `gh`.
- R10. Without `--dry-run`, the command calls `gh` with an argument list (no shell), the body on the standard input, and the environment of the person unchanged; it reads no factory token or config. When `gh` is not found or exits with an error, the command prints the error of `gh` and exits with code 1.
- R11. The root `package.json` has `"sim:seed": "pnpm --filter @ai-factory/factory sim:seed"`. The factory `package.json` has `"sim:seed": "node --import tsx scripts/sim-seed.ts"`.
- R12. The script finds the catalog from its own file location (`import.meta.url`), not from the current folder.
- R13. `apps/factory/tsconfig.json` includes `scripts`, so the type check covers `sim-seed.ts`.
- R14. `README.md` has a `sim:seed` section: the command, the options, the default label, the need for `gh` and `gh auth login`, the label that must exist, and the list of scenarios with one line each.
- R15. `docs/DECISIONS.md` records the catalog, the seed command, the title and body format, the default label, and why it uses `gh` with the account of the person.
- R16. The factory type check, the lint, and the tests pass.

## Design

```mermaid
flowchart LR
  A[pnpm sim:seed args] --> B[parseArgs]
  B --> C[loadScenarios sim-scenarios.yaml]
  C --> D[select scenarios by name]
  D --> E[buildIssue: title, label, body]
  E -->|--dry-run| F[print issue]
  E -->|else| G[gh issue create, body on stdin]
```

Catalog format (`apps/factory/sim-scenarios.yaml`):

```yaml
scenarios:
  - name: review-rework
    title: The review requests changes one time, then approves
    description: The first review gives one blocking finding. The fix round runs, and the second review approves. The task gets a PR.
    sim: |
      review: [changes, approve]
```

`apps/factory/scripts/sim-seed.ts` exports pure functions for the tests and runs `main()` only when the file is the entry point (`process.argv[1]` equals `fileURLToPath(import.meta.url)`):

- `parseArgs(argv: string[])`: gives `{ repo, label, dryRun, names }` or throws an error with the usage text.
- `loadScenarios(path?: string)`: reads the YAML, checks it with zod (`.strict()` objects), and checks unique names.
- `selectScenarios(all, names)`: all scenarios when `names` is empty; else the named ones, or an error for unknown names (R7).
- `buildIssue(scenario, label)`: gives `{ title, label, body }`. Body: `` `${description}\n\n```sim\n${sim.trimEnd()}\n```\n` ``.
- `formatIssue(issue)`: the dry-run text: `--- <title>`, `label: <label>`, the body.
- `main(argv)`: catches the errors, prints them to the standard error, and sets exit code 1. It calls `execFileSync('gh', ['issue', 'create', '--repo', repo, '--title', title, '--label', label, '--body-file', '-'], { input: body })`.

The default label `factory-dev` is a constant in the script. It is a setting of a developer command, not of the factory, so it does not go to `factory.defaults.yaml`. The issue title `sim: <title>` has a space after the colon, so the old marker pattern does not match it.

The `check` line of `flaky` has an effect only when the pipeline of the repository has a project check. The README tells this.

## Tests

New file `apps/factory/test/sim-seed.test.ts`:

- The catalog loads; it has the ten names of R1; the names are unique (R1, R5).
- For each scenario, `parseSimScript(buildIssue(s, 'x').body)` is ok and equal to `parseSimScript` of the `sim` block alone, and equal to the script of R2 (R2, R4).
- `loadScenarios()` on a temporary file with a duplicate name, a missing field, or an unknown field gives an error (R3).
- `parseArgs`: with no `--repo`, a bad repo, an unknown option: error. `--` is ignored. Default label `factory-dev`. `--label` changes it (R6, R8).
- `selectScenarios` with an unknown name gives an error with the name and the known names (R7).
- `buildIssue` gives the title `sim: <title>` and the body format (Design).
- A run of `node --import tsx scripts/sim-seed.ts --dry-run --repo o/r` with `PATH` that has no `gh` exits with 0 and prints one `--- sim:` header for each scenario (R9). A run with an unknown scenario exits with 1 (R7).

## Out of scope

- Changes to the parser, the simulated agent, the simulated check, or the simulated PR review (story `sim-script`).
- The tests for each outcome of each role (story `sim-outcome-tests`).
- The creation of the label, the removal of old test issues, and a check for issues that already exist.
- Use of the factory GitHub client or token for the seed.
