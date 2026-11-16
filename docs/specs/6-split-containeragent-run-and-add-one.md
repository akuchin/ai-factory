## Summary

**Problem**: the code that runs a project script with a time limit exists two times (for the project check and for the project preparation), so a fix can miss one copy. The method that runs a coding agent in a container has about 240 lines and is hard to change.

**Idea**: one shared function starts a script in the container, stops it at its time limit or when the run stops, and keeps the last output lines. The check and the preparation both call it, so one copy of the logic stays. The long agent method becomes a short list of calls to small methods, one for each stage, in the same sequence.

**What the agent will do**:
1. Add the shared time-limit function in the new file `apps/factory/src/runner/exec-with-timeout.ts`, so that the logic has one home.
2. Use it for the project check in `apps/factory/src/temporal/activities.ts` and remove the old copy there.
3. Use it for the preparation in `apps/factory/src/agent/container-agent.ts` and remove the old copy there.
4. Move each stage of the agent run in `container-agent.ts` (setup, secret files, preparation, agent, secret removal, finish, output read) into its own private method.
5. Add unit tests for the shared function in `apps/factory/test/`.

**Result**: two copies of the time-limit code and one very long method → one copy and a short method; the operator sees the same logs, errors, and check findings.

**No change**: the container shell scripts, the pipeline settings and limits, the prompts, the runners, the dashboard, and `docs/DECISIONS.md`.

**Risks and assumptions**:
- When the whole run stops during a check, the check now ends with the same "cancelled" error as the preparation; the run is stopped, so its check result is not used.
- A small log difference (for example empty lines) can break a test; the design keeps each current difference as an option.

## Goal

Keep one copy of the logic that runs a script with a time limit. Make `ContainerAgent.run` short and readable. Do not change the behavior.

## Current behavior

Two functions have almost the same code:

- `execCheck` in `apps/factory/src/temporal/activities.ts` (called by `runCheck`). It runs `/work/check/check.sh` with `check.maxSeconds`. It:
  - makes an `AbortController`, a timer that sets `timedOut` and aborts it, and a listener that aborts it when the parent signal aborts;
  - logs each output line as `[check] <line>` (also empty lines) and keeps the last `CHECK_TAIL_LINES` (200) lines;
  - in the catch block: throws again if the parent signal is aborted or if `timedOut` is false; else sets `exitCode = -1`;
  - returns `{ exitCode: timedOut ? -1 : exitCode, timedOut, lines }`. The `timedOut ? -1` part is necessary: the Docker runner can resolve `exec` with the exit code of the killed process (for example 137) and not throw;
  - passes the `simulate` option for the simulated runner.
  `runCheck` measures the seconds itself.
- The prepare block in `ContainerAgent.run` in `apps/factory/src/agent/container-agent.ts`. It runs `sh /work/in/prepare-run.sh` with `prepare.maxSeconds`. It has the same controller, timer, and listener. It:
  - skips empty lines, logs each line as `[prepare] <line>`, and keeps the last 20 lines; the error uses the last 5;
  - in the catch block: throws again if the parent signal is aborted or if `timedOut` is false;
  - after the `finally` block: throws `AbortError` if the parent signal is aborted;
  - measures the seconds.

`ContainerAgent.run` has about 240 lines. It does all stages in one body: input copy, setup, secret install, prepare, agent run, secret removal, finish (code role), output read, and result build.

## Required behavior

One helper runs a command with a time limit. `execCheck` and the prepare step use it. `ContainerAgent.run` calls one private method for each stage. The log events, the errors, the results, and the sequence of the commands in the container do not change.

## Requirements

- R1. A new exported function `execWithTimeout` is in `apps/factory/src/runner/exec-with-timeout.ts`. It takes `(runner, workspace, cmd, options)`. The options are: `maxSeconds`, `signal` (the parent signal), `env`, `tailLines`, `prefix`, `emit`, `skipBlankLines` (default `false`), and `simulate` (passed to `runner.exec`). It returns `Promise<{ exitCode: number; timedOut: boolean; tail: string[]; seconds: number }>`.
- R2. The helper logs each output line as a `runner` log event with the text `[<prefix>] <line>`, level `info` for stdout and `warn` for stderr. With `skipBlankLines: true`, it does not log or keep a line that has only white space.
- R3. `tail` contains not more than `tailLines` lines: the last lines of stdout and stderr, in the sequence of arrival.
- R4. When the time limit is reached, the helper aborts the command and returns `timedOut: true` and `exitCode: -1`. This is true when `runner.exec` throws and also when it resolves with an exit code.
- R5. When the parent signal is aborted, the helper aborts the command. If `runner.exec` throws, the helper throws the same error. If `runner.exec` resolves, the helper throws `AbortError`.
- R6. When `runner.exec` throws, the time limit is not reached, and the parent signal is not aborted, the helper throws the same error.
- R7. The helper always clears its timer and removes its listener from the parent signal, also after an error.
- R8. `seconds` is the rounded number of seconds from the start of the command to its end.
- R9. `execCheck` is removed or becomes a thin call to the helper with `prefix: 'check'`, `tailLines: CHECK_TAIL_LINES`, and the `simulate` option. `runCheck` uses the returned `seconds` and `tail`. `runCheck` contains no `timedOut ? -1` expression and no own timer: the helper gives the value.
- R10. The prepare step uses the helper with `prefix: 'prepare'`, `tailLines: 20`, and `skipBlankLines: true`. Its error text uses the last 5 lines of `tail`, as now.
- R11. `activities.ts` and `container-agent.ts` contain no `AbortController` and no `setTimeout` for a script time limit. A search for `timedOut = true` in `apps/factory/src` finds only the helper.
- R12. `ContainerAgent.run` calls private methods for these stages: setup, secrets install, prepare, agent run, secrets remove, finish, and read of the output files. `run` has not more than 60 lines.
- R13. The stages run in the same sequence, with the same commands, the same environment variables, and the same log and error texts as before.
- R14. `pnpm -r typecheck` and all existing tests pass with no change to their expected values.

## Design

New file `apps/factory/src/runner/exec-with-timeout.ts`:

```ts
export interface ExecWithTimeoutOptions {
  maxSeconds: number;
  signal: AbortSignal;          // the parent signal of the run
  emit: Emit;
  prefix: string;               // "check" or "prepare"
  tailLines: number;
  env?: Record<string, string>;
  skipBlankLines?: boolean;
  simulate?: ExecOptions['simulate'];
}
export interface ExecWithTimeoutResult { exitCode: number; timedOut: boolean; tail: string[]; seconds: number }
```

The body is the current logic: an own `AbortController`, a timer that sets `timedOut` and aborts, a parent listener with `once: true`, `try/catch/finally`. After `finally`: if `signal.aborted`, throw `AbortError` (R5). Return `exitCode: timedOut ? -1 : exitCode` (R4).

```mermaid
flowchart TD
  A[start timer and parent listener] --> B[runner.exec]
  B -->|resolves| C{parent aborted?}
  B -->|throws| D{parent aborted or not timed out?}
  D -->|yes| E[throw the error]
  D -->|no| C
  C -->|yes| F[throw AbortError]
  C -->|no| G{timed out?}
  G -->|yes| H[exitCode -1, timedOut true]
  G -->|no| I[exitCode of the command]
```

The `finally` block clears the timer and removes the listener on all paths (R7).

`ContainerAgent.run` keeps the prompt render and the input copy (or moves them to `copyInput`), then calls, for example:

- `runSetup(ctx, gitEnv, log)`
- `installSecrets(ctx, secrets, secretPaths, log)`
- `runPrepare(ctx, input, repo, secrets)`: returns `AgentResult | null`; a result means that the prepare failed.
- `runAgentProcess(ctx, input, secrets, credentials, parser, log)`
- `removeSecrets(ctx, secretPaths, log)`
- `runFinish(ctx, gitEnv, log)` (code role only)
- `readOutputs(ctx)` and `buildResult(...)` for the parse of the output files and the result.

`log` is a small object that holds `runnerLog` and the stderr tail (`tail()`), made once in `run`, so that all stages share the same 5-line stderr tail as now. The exact names and parameters are free if R12 and R13 hold.

## Tests

- New file `apps/factory/test/exec-with-timeout.test.ts` with a fake `Runner` whose `exec` is controlled by the test. Use fake timers or a small `maxSeconds` value.
  - Exit code 0 and 3 are returned with `timedOut: false` (R1).
  - Lines are logged with the prefix and levels; blank lines are skipped only with `skipBlankLines` (R2).
  - The tail keeps only the last `tailLines` lines (R3).
  - Time limit with an `exec` that throws on abort, and with an `exec` that resolves with 137 on abort: both give `{ exitCode: -1, timedOut: true }` (R4).
  - Parent abort with an `exec` that throws and with an `exec` that resolves: the helper throws (R5).
  - An `exec` error without a time limit is thrown again (R6).
  - After each case the parent signal has no listener of the helper (R7).
- Existing tests stay unchanged and pass (R13, R14): `docker-agent.test.ts` (prepare cases), `workflow.test.ts` (check cases), `copilot.test.ts`, `secrets.test.ts`, `scripts.test.ts`.
- R11 and R12 are checked by a review of the code.

## Out of scope

- Changes to the shell scripts, to the prompts, or to the pipeline settings (so no change to `docs/PIPELINE.md`).
- A time limit for the setup, finish, or agent commands.
- Changes to the runners (`docker.ts`, `simulated.ts`).
- Other refactors of `activities.ts`.
