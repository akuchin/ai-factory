## Summary

**Problem**
- Production code of the factory contains parts for the test simulation only: a shared runner option carries fake output, the check asks "is this the simulated runner?", and the simulated agent looks for a hidden write method. One yes/no agent flag controls four different things.

**Idea**
- The simulated runner gets a "responder" when it is created: a function that makes up the output of each command from the command and the files in the fake workspace. The simulated agent puts its files into the workspace with the normal "copy files in" operation. So the shared interfaces carry no simulation data.
- Three flags with clear names replace the single flag: the runner type the agent needs, the use of the repository, and the use of the project secrets and the preparation script.

**What the agent will do**
1. Add the responder to the simulated runner in `apps/factory/src/runner/simulated.ts` and a new `runner/simulated-responder.ts`, and remove the simulation option from `runner/types.ts`, `runner/exec-with-timeout.ts` and `temporal/check.ts`, so that only the simulated runner knows about fake output.
2. Change the simulated agent in `agent/simulated.ts` to use only "copy files in", and remove the unneeded write and read methods of the simulated runner.
3. Replace the single agent flag with the three flags in `agent/types.ts`, and use them in `temporal/agent-step.ts`, `temporal/agent-input.ts` and `temporal/task.ts` (with one named constant for the fake commit ID of a simulated spec approval).
4. Record the decision in `docs/DECISIONS.md`.

**Result**
- Simulation details in the check and the shared runner code → only in the simulated classes. The simulated agent loses its result files on a runner with no hidden method → it gives them on all runners.

**No change**
- The `sim:` markers in the issue text and their effects, the Docker runner, the real agents, the stored fake commit ID.

**Risks and assumptions**
- The gate test harness in `.ai-factory/` cannot change in this task and still uses the old flag, so a fallback reads the old flag until a person updates the harness.

## Goal

The production modules have no knowledge of the simulation. They use only the `Runner` and `Agent` interfaces. The simulation lives in `SimulatedRunner`, `SimulatedAgent`, and a responder of the simulated runner.

## Current behavior

- `ExecOptions.simulate` (`apps/factory/src/runner/types.ts:34`) carries fake output. Only `SimulatedRunner.exec` reads it.
- `ExecWithTimeoutOptions.simulate` (`runner/exec-with-timeout.ts:13, 57`) passes it on.
- `execCheck` (`temporal/check.ts:50, 62`) checks `runner.type === 'simulated'` and calls `simulatedCheck` of `agent/simulated.ts`. `CheckRunOptions.issueBody` exists only for this call. `temporal/agent-step.ts:92` fills it.
- `SimulatedAgent.run` (`agent/simulated.ts:78`) puts `simulate` into each `exec` call.
- `SimulatedAgent.run` (`agent/simulated.ts:144-147`) checks `'writeFile' in runner`. On a runner with no `writeFile` method, `out/notes.md` and the result file are not written, so `copyOut` returns nothing. Because of this, `LocalRunner` in `.ai-factory/gates/harness.ts:186-189` forwards `writeFile`.
- `SimulatedRunner.readFile` (`runner/simulated.ts:50-52`) has no caller.
- `Agent.needsRepository` (`agent/types.ts:134`) decides four things:
  - `temporal/agent-step.ts:61`: the run needs a runner of type `docker`.
  - `temporal/agent-step.ts:120`: the factory prepares the repository bundle.
  - `temporal/agent-input.ts:93`: the factory loads the project secrets.
  - `temporal/agent-input.ts:179`: the agent gets the `prepare` script.
  - `temporal/task.ts:65-68`: `commitSpec` commits the spec only when the code agent has the flag. Otherwise it records the magic SHA `'simulated'`.
- The agents with the flag: `ContainerAgent` (`true`), `SimulatedAgent` (`false`), the test agents in `apps/factory/test/helpers/activities-env.ts`, and `ScriptedAgent` (`false`) and `GitEditAgent` (`true`) in `.ai-factory/gates/harness.ts`.

## Required behavior

- `SimulatedRunner` gets the output of each command from a responder. The responder gets the command, the files of the workspace, and the environment of the command.
- The default responder gives the same output as the current code for the simulated check, the simulated agent commands, and all other commands.
- The simulated agent writes its result files with `copyIn`. It works the same on each `Runner`.
- The factory decides each of the four things with a property that has a clear name.
- The gate harness in `.ai-factory/gates/harness.ts` works with no change.

## Requirements

1. **R1** `ExecOptions` and `ExecWithTimeoutOptions` have no `simulate` field. `CheckRunOptions` has no `issueBody` field.
2. **R2** No module in `apps/factory/src` other than `runner/simulated.ts` and `runner/simulated-responder.ts` compares `runner.type` with `'simulated'`. No module in `apps/factory/src` uses the `in` operator to find a method of a runner or an agent.
3. **R3** The constructor of `SimulatedRunner` is `(name, host, slots, responder?)`. The type of the responder is `SimulatedResponder = (cmd: string[], ws: { files: ReadonlyMap<string, Uint8Array>; env: Record<string, string> }) => { stdout: string[]; exitCode: number; durationMs: number }`. With no responder, the runner uses `defaultResponder` of `runner/simulated-responder.ts`.
4. **R4** `SimulatedRunner.exec` calls the responder one time for each command. It sends the lines of `stdout` to `onStdout` across `durationMs`, as the current code does. An empty `stdout` sends one empty line. It returns `exitCode`. It stops with the abort signal, as now.
5. **R5** `defaultResponder` gives this output:
   - The check command (the command text contains `/work/check/check.sh` and the workspace has `check/check.sh`): the output of `simulatedCheck(issueText, round)` with `durationMs` 1500. `issueText` is the text of `input/issue.md` in the workspace, or empty if the file does not exist. `round` is `Number(env.FACTORY_ROUND ?? 0)`.
   - The command `['sim-exec', <path>]` where `<path>` is a JSON file in the workspace with `{ stdout, exitCode, durationMs }`: that content.
   - All other commands: `stdout` `['$ <command words joined by spaces>']`, `exitCode` 0, `durationMs` 200.
6. **R6** `simulatedCheck` moves from `agent/simulated.ts` to `runner/simulated-responder.ts`. Its result does not change. `sim:check` fails the check in round 0 and passes it in later rounds, as now.
7. **R7** For each `exec` action, `SimulatedAgent` first copies `sim/exec/<n>.json` into the workspace with `copyIn`, and then runs `['sim-exec', 'sim/exec/<n>.json']`. `<n>` is the call number. The `tool.call` event still shows the original command (for example `./gradlew test`). The runner log and the `tool.result` event show the same lines and exit code as now.
8. **R8** `SimulatedAgent` writes `out/notes.md` and its result file (`out/spec.md` or `out/<step>.md`) with `runner.copyIn`. `SimulatedRunner` has no `writeFile` and no `readFile` method.
9. **R9** On a `Runner` that only forwards the methods of the `Runner` interface to a `SimulatedRunner`, the result of `SimulatedAgent` has `out/notes.md` and the result file in `outputs`.
10. **R10** `Agent` has no required `needsRepository` field. It has these three required fields:
    - `requiredRunnerType: 'docker' | null`: the run only goes to a runner of this type. `null`: any runner.
    - `usesRepository: boolean`: the factory prepares the repository bundle for the run, and `commitSpec` commits the approved spec to the task branch when the code agent has it.
    - `usesWorkspaceInputs: boolean`: the factory loads the project secrets and gives the `prepare` script.
11. **R11** `ContainerAgent` has `'docker'`, `true`, `true`. `SimulatedAgent` has `null`, `false`, `false`.
12. **R12** One function `agentTraits(agent)` in `agent/types.ts` returns the three values. All callers in `apps/factory/src` use it. When a field is `undefined`, it uses the optional legacy field `needsRepository`: `true` gives `'docker'`, `true`, `true`; a missing or `false` value gives `null`, `false`, `false`. The comment on the fallback tells that the agents of `.ai-factory/gates/harness.ts` still declare only `needsRepository`.
13. **R13** `SIMULATED_SHA = 'simulated'` is exported from `agent/simulated.ts`. `commitSpec` uses it in place of the two `'simulated'` strings. The stored value does not change.
14. **R14** The gate tests (`sh .ai-factory/check.sh` with no change in `.ai-factory/`) pass. `pnpm -r typecheck` and `pnpm -r test` pass.

## Design

```mermaid
sequenceDiagram
    participant S as SimulatedAgent
    participant R as SimulatedRunner
    participant P as Responder
    participant C as runCheck
    S->>R: copyIn input/issue.md
    S->>R: copyIn sim/exec/1.json
    S->>R: exec ["sim-exec", "sim/exec/1.json"]
    R->>P: cmd, files, env
    P-->>R: stdout, exitCode, durationMs
    R-->>S: onStdout lines, exitCode
    S->>R: copyIn out/notes.md, out/spec.md
    S->>R: copyOut
    C->>R: copyIn check/check.sh
    C->>R: exec check command, env FACTORY_ROUND
    R->>P: cmd, files, env
    P-->>R: simulatedCheck(issue.md, round)
```

| File | Change |
|---|---|
| `apps/factory/src/runner/types.ts` | Remove `ExecOptions.simulate`. |
| `apps/factory/src/runner/exec-with-timeout.ts` | Remove `simulate` from the options and from the `exec` call. |
| `apps/factory/src/runner/simulated-responder.ts` | New. `SimulatedResponder`, `defaultResponder`, `simulatedCheck` (moved). |
| `apps/factory/src/runner/simulated.ts` | Responder parameter. `exec` uses the responder. Remove `writeFile` and `readFile`. |
| `apps/factory/src/agent/simulated.ts` | `sim-exec` files, `copyIn` for the results, `SIMULATED_SHA`, the three new fields. Remove `simulatedCheck`. |
| `apps/factory/src/agent/types.ts` | The three fields, optional `needsRepository`, `agentTraits`. Correct the comment "Only for agents with needsRepository" on `AgentInput.repository`. |
| `apps/factory/src/agent/container-agent.ts` | The three fields in place of `needsRepository`. |
| `apps/factory/src/temporal/check.ts` | Remove the `runner.type` check, `simulate`, and `issueBody`. |
| `apps/factory/src/temporal/agent-step.ts` | Runner filter with `requiredRunnerType`. Repository with `usesRepository`. Remove `issueBody`. |
| `apps/factory/src/temporal/agent-input.ts` | Secrets and `prepare` with `usesWorkspaceInputs`. |
| `apps/factory/src/temporal/task.ts` | `commitSpec` with `usesRepository` of the code agent and `SIMULATED_SHA`. |
| `apps/factory/test/helpers/activities-env.ts` | Test agents use the three fields. |
| `docs/DECISIONS.md` | New decision "Simulation stays in the simulated classes" in the stage 1 part, near "Agent and Runner interfaces": the responder, the `sim-exec` files, the three agent fields, and the fallback for the gate harness. |

- The runner filter: `(r) => t.requiredRunnerType === null || r.type === t.requiredRunnerType`. This compares with `'docker'` only, so R2 holds.
- The fallback in R12 is necessary because the factory refuses a change in `.ai-factory/`, and `GitEditAgent` there needs a Docker runner and the repository. With no fallback, the gate tests fail.
- `LocalRunner.writeFile` in the harness stays. It calls `inner.writeFile`, which no longer exists, but no code calls `LocalRunner.writeFile`. The check does not typecheck `.ai-factory/`, so the build is not affected.
- No change of `docs/PIPELINE.md`: the pipeline settings do not change.

## Tests

- `apps/factory/test/simulated-runner.test.ts` (new):
  - R3, R4: a custom responder gets the command, a file that was copied in, and the `env` of `exec`; the runner returns its `exitCode` and sends its lines to `onStdout`.
  - R5: `defaultResponder` for the check command with `sim:check` in `input/issue.md` and `FACTORY_ROUND` 0 gives exit code 1, and with round 1 gives 0; for `sim-exec` gives the file content; for another command gives `$ <command>` and 0.
  - R8: `SimulatedRunner` has no `writeFile` and no `readFile` property.
- `apps/factory/test/events.test.ts`:
  - R7: with `sim:fail` the code step shows `./gradlew test` in `tool.call` and exit code 1 in `tool.result`.
  - R9: `SimulatedAgent` on a wrapper runner that forwards only the `Runner` methods returns `out/notes.md` and `out/spec.md`.
- `apps/factory/test/activities.test.ts`: the existing `sim:check` test (R6) passes with no change of its expectations.
- `apps/factory/test/agent-traits.test.ts` (new), R10 to R12: the values for `ContainerAgent`, `SimulatedAgent`, an object with only `needsRepository: true`, and an object with only `needsRepository: false`.
- `apps/factory/test/pull-request.test.ts`: the spec commit test uses `SIMULATED_SHA` (R13).
- R1, R2: `pnpm -r typecheck`, and a search in `apps/factory/src` for `'simulated'` comparisons of `runner.type`, for `simulate:`, and for `' in runner'`.
- R14: `sh .ai-factory/check.sh`.

## Out of scope

- The change of `.ai-factory/gates/harness.ts`: remove `LocalRunner.writeFile`, and give `ScriptedAgent` and `GitEditAgent` the three new fields. A person does it outside the factory. After that, a later task removes `needsRepository` and the fallback of `agentTraits`.
- The config value `type: simulated` of a runner and the agent ID `simulated`.
- The simulation markers and their behavior.
- A new value for the stored fake commit ID.
