## Summary

**Problem**
- The three shell scripts that prepare and finish each agent container are text inside a TypeScript file. No shell linter can examine them, the editor shows no shell syntax, and the escapes are easy to get wrong.
- The loop that reads the list of extra repositories is copied in all three scripts.

**Idea**
- The scripts become normal `.sh` files next to the prompt files of the factory. The factory reads them once at start and sends them into the container, as now. The container sees the same scripts, so the run does not change.
- A small shared shell file holds the loop over the extra repositories once. Each script loads it and gives the name of its own function to call for each repository.
- A test runs the shell linter on these files. The agent image of Node projects gets the linter, so the check of the factory runs this test on each task.

**What the agent will do**
1. Move the setup, prepare, and finish scripts from `apps/factory/src/agent/container-agent.ts` to `apps/factory/scripts/setup.sh`, `prepare-run.sh`, and `finish.sh`, so that they are real shell files.
2. Add `apps/factory/scripts/lib.sh` with the one loop over the extra repositories, and use it in the three scripts.
3. Change `container-agent.ts` to read the four files at start and to send the shared file into the container with the others.
4. Add a test that runs the shell linter on the scripts, and add the linter to the Node agent image in `infra/images/agent-node/Dockerfile`, so that the check of the factory runs the test.
5. Record the decision in `docs/DECISIONS.md`.

**Result**
- Before: about 110 lines of shell in a TypeScript string, with no lint. → After: shell files that the editor and the linter examine, and the loop in one place.
- The behavior of a run in the container stays the same.

**No change**
- The prompts, the list of files that the agent sees, the project scripts (prepare and check), and the short generated commands for the secret files.

**Risks and assumptions**
- The scripts must stay POSIX `sh`, because the factory runs them with `sh` (dash in the images).
- The test skips when the linter is not installed on the machine (for example on a laptop with no shellcheck).
- The Node agent image must be built again (`pnpm images`) before the factory check runs the linter.

## Goal

Keep the container scripts of the factory in `.sh` files that shellcheck examines. Keep the loop over `/work/in/with.tsv` in one place. Keep the behavior of a run the same.

## Current behavior

- `apps/factory/src/agent/container-agent.ts` (lines 70-182) has three template strings: `SETUP_SCRIPT`, `PREPARE_SCRIPT`, and `FINISH_SCRIPT`. They use escapes `\\t` and `\\n`.
- `inputBundle()` puts them in `in/setup.sh`, `in/finish.sh`, and (only when the project has a prepare script) `in/prepare-run.sh`.
- The agent runs them with `runner.exec(workspace, ['sh', '/work/in/<name>.sh'], ...)`. `sh` is dash in the Debian images.
- Each script has its own copy of this loop:
  `tab=$(printf '\t'); while IFS="$tab" read -r path repo base tip start; do [ -n "$path" ] || continue; ...; done < /work/in/with.tsv`.
  It is only run when `/work/in/with.tsv` exists.
- `SCRIPT_INPUTS` lists the files in `/work/in` that the prompt does not show to the agent.
- `secretsInstallScript()` and `secretsRemoveScript()` make short scripts from the secret paths. They are data-dependent, not fixed text.
- No test runs shellcheck. `.ai-factory/check.sh` runs the type check and the tests of the repository. A task cannot change `.ai-factory/`.
- The factory image copies the full repository (`COPY . .`), so a new folder `apps/factory/scripts/` is in the image.

## Required behavior

- The fixed shell text is in files in `apps/factory/scripts/`. The factory reads them when the module loads.
- The files that go into the container have the same effect as now, in the same sequence, with the same messages and exit codes.
- The loop over `with.tsv` is in `lib.sh` only.
- shellcheck examines the scripts in a test. The factory check runs it in the image `factory/agent-node:1`.

## Requirements

- R1. The files `apps/factory/scripts/setup.sh`, `apps/factory/scripts/prepare-run.sh`, `apps/factory/scripts/finish.sh`, and `apps/factory/scripts/lib.sh` exist. Each starts with `#!/bin/sh` and a comment that tells what the script does (move the current doc comments).
- R2. `container-agent.ts` has no constant `SETUP_SCRIPT`, `PREPARE_SCRIPT`, or `FINISH_SCRIPT`, and no other multi-line shell text. Only `secretsInstallScript()`, `secretsRemoveScript()`, and the one-line agent command stay.
- R3. `container-agent.ts` reads the four files once, when the module loads, from a folder that it finds with `new URL('../../scripts/', import.meta.url)` (as `FACTORY_PROMPTS_DIR` does). A missing file stops the start of the factory with an error that names the file.
- R4. `inputBundle()` puts the text of each file, byte for byte, in `in/setup.sh`, `in/finish.sh`, `in/lib.sh`, and (only with a prepare script, as now) `in/prepare-run.sh`.
- R5. `SCRIPT_INPUTS` contains `lib.sh`. `agentInputs()` does not return `lib.sh`. The prompt snapshots do not change.
- R6. `lib.sh` defines one function, for example `each_with <function>`. If `/work/in/with.tsv` exists, it calls `<function> <path> <repo> <base> <tip> <start>` for each line with a non-empty path, with stdin from `/dev/null`. It gives an empty `<tip>` when the file has `-`. If the file does not exist, it does nothing. A non-zero result of the function stops the script (`set -eu` in the caller).
- R7. `setup.sh`, `prepare-run.sh`, and `finish.sh` load `lib.sh` with `. /work/in/lib.sh` and use `each_with`. No other script has a `while ... read` loop over `with.tsv`.
- R8. The behavior is the same as now:
  - `setup.sh` checks out `/work/repo` first, then each "with" repository. A path that exists already stops with exit 1 and the same message. The path goes to `.git/info/exclude` of the main repository.
  - `prepare-run.sh` runs `/work/in/prepare.sh` in `/work/repo`, then guards `/work/repo`, then each "with" repository. A change of a tracked file stops with exit 3.
  - `finish.sh` makes `/work/out/with` and collects each "with" repository first (only when `with.tsv` exists), then collects `/work/repo` into `/work/out/branch.bundle`.
- R9. All scripts are POSIX `sh`: no bash features. They run with `sh` in the container, as now. The calls in `container-agent.ts` do not change.
- R10. A new test `apps/factory/test/scripts.test.ts` runs `shellcheck --shell=sh --external-sources` on the four files (from the folder `apps/factory/scripts`, so that `# shellcheck source=lib.sh` resolves). The test fails on any finding. It skips (`describe.skipIf`) when `shellcheck` is not on the PATH, and the file comment tells this.
- R11. shellcheck reports no finding for the four files. A `# shellcheck disable=...` directive is permitted only with a comment that tells the reason.
- R12. `infra/images/agent-node/Dockerfile` installs the Debian package `shellcheck`, so the check of the factory (normal tests, step 3 of `.ai-factory/check.sh`) runs the test of R10.
- R13. `docs/DECISIONS.md` records the decision: the scripts are files in `apps/factory/scripts/`, `lib.sh` has the loop, and the shellcheck test with its skip rule. The line of `factory/agent-node:1` names shellcheck. `docs/ARCHITECTURE.md` and `README.md` are updated if they describe the scripts as strings or list the tools of the Node image.
- R14. The existing tests pass, including `docker-agent.test.ts` and `docker-copilot.test.ts` when Docker and the image are available.

## Design

```mermaid
flowchart LR
  files["apps/factory/scripts/*.sh"] -- "read at module load" --> ca["container-agent.ts"]
  ca -- "inputBundle()" --> win["/work/in: setup.sh, lib.sh, prepare-run.sh, finish.sh"]
  win -- "sh /work/in/setup.sh" --> c["agent container"]
  lib["lib.sh: each_with"] -. "sourced by" .-> win
```

- Load: in `container-agent.ts`, a small helper `readScript(name)` uses `readFileSync` on `SCRIPTS_DIR + name` and throws `Error("The factory script <name> is not in <dir>.")` on a failure. Four module constants hold the texts. A synchronous read keeps `inputBundle()` synchronous, so no caller changes.
- `lib.sh`:

```sh
#!/bin/sh
# The shared functions of the factory scripts. The scripts load it with ". /work/in/lib.sh".

# each_with <function>: calls <function> <path> <repo> <base> <tip> <start> for each line of /work/in/with.tsv.
# <tip> is empty if the repository has no task branch yet. The function gets no stdin.
each_with() {
  [ -f /work/in/with.tsv ] || return 0
  tab=$(printf '\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    [ "$tip" != "-" ] || tip=""
    "$1" "$path" "$repo" "$base" "$tip" "$start" </dev/null
  done < /work/in/with.tsv
}
```

- Under `set -e`, a function that fails inside a `while` body in the current shell stops the script. This keeps the current exit codes (1 in setup, 3 in prepare). The implementer must keep the call as a simple command (not in `if`, `&&`, or `||`), else `set -e` does not apply.
- The callbacks: `setup.sh` gets `setup_with()` (the exists check, the exclude line, and `checkout`). `prepare-run.sh` gets `guard_with()` that calls `guard "/work/repo/$1"`. `finish.sh` gets `collect_with()` that calls `collect "/work/repo/$1" "$5" "/work/out/with/$1.bundle"`. `finish.sh` does `[ ! -f /work/in/with.tsv ] || mkdir -p /work/out/with` before the loop, as now.
- Each script has `# shellcheck source=lib.sh` above the `. /work/in/lib.sh` line. The variables that the loop reads but a callback does not use stay local to `lib.sh`, so SC2034 does not occur.
- The callbacks `cd` into folders, as the current code does. The next call uses absolute paths, so this is safe.
- The files have LF line endings. The factory sends the text as it is.

## Tests

- `scripts.test.ts` (new, R10, R11): run shellcheck on the four files. Expect exit 0 and an empty output.
- `scripts.test.ts` or `prompts.test.ts` (R4, R5): `inputBundle()` gives `in/lib.sh`, `in/setup.sh`, and `in/finish.sh` with the same bytes as the files in `apps/factory/scripts/`. With a prepare script it also gives `in/prepare-run.sh`; with no prepare script it does not. `agentInputs()` does not contain `lib.sh`, `setup.sh`, `finish.sh`, or `prepare-run.sh`.
- `prompts.test.ts`: the snapshots do not change (R5).
- `docker-agent.test.ts` and `docker-copilot.test.ts` (R8, R14): they run the real scripts in a container, with "with" repositories and a prepare script. They must pass with no change of the expected values.
- A local manual test (optional): `sh -n` on each file.

## Out of scope

- A change of the secret scripts `secretsInstallScript()` and `secretsRemoveScript()`. Their text comes from the paths of `factory.yaml`.
- A change of `.ai-factory/check.sh` (only a person changes `.ai-factory/`). The test of R10 runs through the normal tests.
- A change to bash, or a change of how the runner calls the scripts.
- shellcheck of other shell files of the repository (for example `.ai-factory/check.sh`, the image scripts, the skills).
