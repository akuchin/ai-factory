## Summary

**Problem**: the container-agent code is hard to change: one 100-line method decides the run result, and "run a command, stop on error" is copied four times. A "Stop" during the removal of the secret files ends as an error, not as a stopped run.
**Idea**: one object holds the state of a run (the container, the repository data, the log) and has one helper that runs a command and stops on an abort or an error. The long result method becomes small file readers and one pure outcome function that we test without a container. The texts and the outcomes stay the same.
**What the agent will do**:
1. Add the run object and its command helper, and use it in all steps in `apps/factory/src/agent/container-agent.ts`, so that the repeated code goes away.
2. Split the result method into file readers and one outcome function, and add unit tests for this function.
3. Add one shell-quote function for the agent command and the secret-file scripts, so the scripts do not depend on the path check of the config.
4. Export the lists of the run outcomes and the finding severities from `packages/shared/src/events.ts`, and build the types and the file checks from them.
5. Add one "failed result" helper in `apps/factory/src/agent/types.ts` and use it in the real agent and the simulated agent.
6. Rename the check "the task branch has commits" to tell what it checks, and record the rule in `docs/DECISIONS.md`.
**Result**: long methods with many parameters → short methods; "Stop" during the secret removal: error → stopped run; all else: no change.
**No change**: the container scripts, the prompts, the workflow, the dashboard; a code run with no new commits still succeeds if the task branch had commits before (kept on purpose).
**Risks and assumptions**: the Docker tests do not run everywhere, so the unit tests cover the outcome rules; a moved line can change an error text, so the tests compare the texts.

## Goal

Make `ContainerAgent` (`apps/factory/src/agent/container-agent.ts`) easy to read, test and change. Keep its behavior. The single intended behavior change: `removeSecrets` throws `AbortError` when the run is stopped.

## Current behavior

- `run` and its helpers get the same values (`ctx`, `repo`, `log`, `gitEnv`, `secrets`) as separate parameters. `copyInput` has 5 parameters, `runAgentProcess` has 5, `buildResult` has 7.
- `buildResult` has about 100 lines. It computes the usage, maps the agent errors, parses `out/result.json`, `out/findings.json` and `out/replies.json`, collects the bundles, and decides the outcome. The value `problem` is a nested ternary. The fallback `error ?? declared?.summary ?? ...` is written two times.
- `runSetup`, `installSecrets`, `removeSecrets` and `runFinish` repeat: `runner.exec`, check `signal.aborted`, check the exit code, throw `Error` with `log.tail()`. `removeSecrets` has no abort check: on "Stop" it throws `Error`, not `AbortError`.
- `runAgentProcess` quotes the command with correct POSIX quoting. `secretsInstallScript` and `secretsRemoveScript` use `'${p}'`. They are safe only because the config check in `apps/factory/src/config.ts` permits only `[A-Za-z0-9._/-]` in the paths.
- `hasWork` is true if a new bundle exists, or if `repo.branchTip` or a `with` branch tip exists. So a code run with no new commits succeeds when the task branch existed before the run. The name does not tell this.
- The zod enums `ResultFile.outcome` and `FindingsFile[].severity` repeat the values of `RunOutcome` and `FindingSeverity` (`packages/shared/src/events.ts`). The cast `f.severity as FindingSeverity` is not necessary.
- Failed results are object literals in `runPrepare`, in the local `fail` of `buildResult`, and in `SimulatedAgent.run`.

## Required behavior

- The same inputs give the same `AgentResult`, the same events and the same error texts as before.
- Exception: when the signal is aborted during the removal of the secret files, `run` throws `AbortError`.

## Requirements

1. **R1** `packages/shared/src/events.ts` exports `RUN_OUTCOMES = ['succeeded', 'failed', 'blocked', 'cancelled'] as const` and `FINDING_SEVERITIES = ['blocking', 'major', 'minor', 'info'] as const`. `RunOutcome` and `FindingSeverity` are `(typeof X)[number]`. Their values do not change.
2. **R2** `ResultFile` and `FindingsFile` in `container-agent.ts` build their zod enums from these constants. The outcomes that an agent can declare are `RUN_OUTCOMES` without `'cancelled'`, written once as a typed constant. No `as FindingSeverity` cast stays.
3. **R3** A function `shQuote(s: string): string` returns `s` in single quotes, with each `'` written as `'\''`. The agent command, `secretsInstallScript` and `secretsRemoveScript` use it. No other quoting code stays in `container-agent.ts`.
4. **R4** For paths that the config permits, `secretsInstallScript` and `secretsRemoveScript` return the same text as before. For a path with `'` or a space, the script gives the path to `install` and `rm` as one argument.
5. **R5** A class `AgentRunSession` holds `ctx`, `repo`, `log` and `gitEnv`. It has `exec(cmd, env?)`, which calls `runner.exec` with the signal, the env and the log callbacks and returns the exit code, and `mustExec(cmd, failText, env?)`. `mustExec` throws `AbortError` if the signal is aborted after the command. Else, if the exit code is not 0, it throws `Error(failText(exitCode) + log.tail())`.
6. **R6** The setup, the install of the secret files, the removal of the secret files, and the finish use `mustExec`. Their error texts stay as now:
   - `The repository setup failed with exit code N…`
   - `Cannot put the secret files in the container (exit code N)…`
   - `Cannot remove the secret files (exit code N)…`
   - `Cannot collect the commits: exit code N…`
7. **R7** When the signal is aborted during the removal of the secret files, `run` throws `AbortError`.
8. **R8** `apps/factory/src/agent/types.ts` exports `failedResult(error, opts?)` with `opts: { summary?, usage?, outputs?, model? }`. The defaults are `'The agent run failed.'`, `ZERO_USAGE`, `{}` and no model. The result has `outcome: 'failed'`, `checkpoint: null`, `findings: []`. `runPrepare`, the result code of `ContainerAgent`, and the `sim:fail` and `sim:specfail` results of `SimulatedAgent` use it.
9. **R9** `buildResult` is split into `readDeclared`, `readFindings`, `readReplies`, `collectBundles` and a pure exported function `decideOutcome`. The readers send the same warning events as now.
10. **R10** `decideOutcome` has one object parameter with: the role, the declared result (or null), the last answer of the agent, the value "the task branch has commits", the text of `out/problem.md` (or null), and the content of `out/notes.md` (or null). It returns `outcome`, `summary`, `error`, `checkpoint` and `problem`. It does no I/O and sends no events. It applies these rules:
    - The outcome is the declared outcome, else `succeeded`.
    - A `code` run with the outcome `succeeded` and no commits on the task branch gets `failed` and the error `The agent made no commits.`
    - The summary is the declared summary, else the first 300 characters of the last answer, else `<role> finished.`
    - The error is absent for `succeeded`. Else it is the error, else the declared summary, else `The agent did not finish the work.`
    - The checkpoint is the notes for the roles `spec` and `code` with the outcome `succeeded` or `blocked`. Else it is null.
    - The problem is present only for `blocked`: the problem file text, else the error, else the declared summary, else `The agent gave no report.`
    The fallback "error, else declared summary" is written once.
11. **R11** `hasWork` gets the name `branchHasCommits`. A comment says: true if this run made new commits, or if the task branch of a repository had commits before the run. The rule does not change. `docs/DECISIONS.md` records this rule.
12. **R12** No method of `ContainerAgent` and of `AgentRunSession` has more than 50 lines or more than 4 parameters.
13. **R13** `pnpm lint`, `pnpm typecheck` and `pnpm test` pass. The existing tests are not changed, except for imports.

## Design

Files:

| File | Change |
|---|---|
| `packages/shared/src/events.ts` | `RUN_OUTCOMES`, `FINDING_SEVERITIES`; types built from them (R1) |
| `apps/factory/src/agent/shell.ts` (new) | `shQuote` (R3) |
| `apps/factory/src/agent/run-session.ts` (new) | `AgentRunSession`, `RunLog`, `makeLog` moved from `container-agent.ts` (R5) |
| `apps/factory/src/agent/outcome.ts` (new) | `decideOutcome` and its input and output types (R10) |
| `apps/factory/src/agent/types.ts` | `failedResult` (R8) |
| `apps/factory/src/agent/container-agent.ts` | uses the above; split of `buildResult` (R2, R4, R6, R7, R9, R11) |
| `apps/factory/src/agent/simulated.ts` | uses `failedResult` (R8) |
| `docs/DECISIONS.md` | the rule of R11, in "Repository transfer" |

The new flow of `run`:

```mermaid
sequenceDiagram
  participant A as ContainerAgent.run
  participant S as AgentRunSession
  participant C as Container
  A->>C: copyInput (prompt and input files)
  A->>S: create with ctx, repo, log, gitEnv
  A->>S: mustExec setup.sh
  S->>C: exec
  A->>S: mustExec secret install script
  A->>A: runPrepare (execWithTimeout, failedResult on error)
  A->>S: exec agent command (quoted with shQuote)
  A->>S: mustExec secret remove script
  A->>S: mustExec finish.sh (code role only)
  A->>C: copyOut out/
  A->>A: buildResult
```

`buildResult(input, session, agentEnd)` with `agentEnd = { out, parser, exitCode }`:

```mermaid
flowchart TD
  start["buildResult"] --> usage["finalUsage"]
  usage --> err{"no result, or error, or exit code not 0?"}
  err -- yes --> fail["failedResult with the same texts as now"]
  err -- no --> decl["readDeclared: out/result.json"]
  decl --> find["readFindings: review and qa"]
  find -- "missing or bad" --> fail
  find --> spec{"spec role and no out/spec.md?"}
  spec -- yes --> fail
  spec -- no --> rep["readReplies: spec role with comments"]
  rep --> bund["collectBundles: branch and with bundles"]
  bund --> dec["decideOutcome (pure)"]
  dec --> res["AgentResult"]
```

Notes:
- `readFindings` returns `Finding[]`, or `null` when the file is missing or not correct. It sends the `finding` events. Because the zod enum comes from `FINDING_SEVERITIES`, the parsed severity has the type `FindingSeverity`.
- `collectBundles(out, repo)` returns `{ branchBundle, withBundles, branchHasCommits }`.
- `AgentRunSession.exec` sends stdout lines as `info` and stderr lines as `warn` through `log.runnerLog`. The removal script sent no stdout before; `rm -f` prints nothing, so the log does not change.
- The agent process does not use `AgentRunSession.exec`, because its stdout goes to the stream parser. It uses `session.ctx` and keeps its own abort check.
- `failedResult` stays in `types.ts`, because the two agent classes import it from there.
- `decideOutcome` receives the problem file as text. `buildResult` decodes it.

## Tests

- `apps/factory/test/outcome.test.ts` (new), for R10: one test for each rule. At least:
  - no declared result → `succeeded` with the last answer as the summary;
  - empty last answer → `<role> finished.`;
  - `code` with no commits → `failed`, `The agent made no commits.`;
  - `code` with no new commits but commits before the run → `succeeded`;
  - declared `failed` with no error → the error is the declared summary, else the default text;
  - `blocked` with and without `out/problem.md`;
  - checkpoint for `spec` and `code` on `succeeded` and `blocked`, null for `failed` and for `review`.
- `apps/factory/test/container-agent.test.ts`, for R3 and R4: `shQuote` with a plain text, an empty text, and a text with `'`; the old outputs of the two secret scripts for config-valid paths; a path with `'` and a space.
- For R5, R6 and R7: `AgentRunSession.mustExec` with a fake `Runner` object: exit code 0 → no error; exit code 2 → `Error` with the given text and the stderr tail; an aborted signal → `AbortError`.
- For R8: `failedResult` defaults and options.
- R1 and R2: the type check, and a `FindingsFile` test where an unknown severity becomes `info`.
- R12: a check by reading the code in the review.
- R13: `pnpm lint`, `pnpm typecheck`, and `pnpm test`.

## Out of scope

- A change of the rule "a code run with no new commits succeeds if the task branch had commits before". The issue permits this option, and the acceptance requires no behavior change. A stricter rule can be a separate issue.
- Changes in `apps/factory/scripts/*.sh`, in `ClaudeCodeAgent` and in `CopilotCliAgent`, except imports.
- Removal of the path check in the config. It stays as a second protection.
- Changes in `execWithTimeout` and in `runPrepare` beyond the use of `failedResult`.
