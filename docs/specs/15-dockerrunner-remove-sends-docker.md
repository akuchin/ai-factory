## Summary

**Problem**
- When the factory removes the container of a run, it sends more Docker commands than necessary. Each run sends 3 to 5 commands. A run with no Docker daemon of its own also looks for a network that cannot exist.

**Idea**
- All containers and the network of a run carry a mark with the run ID. One search by this mark already finds the workspace container, so a separate removal of the workspace by its ID is not necessary.
- The search also tells which networks each container is on. A run with no Docker daemon uses only the default network, so the factory looks for a run network only when a container is on another network, or when it found no container.

**What the agent will do**
1. Change the removal of a workspace in `apps/factory/src/runner/docker.ts` so that it only does the removal of all items with the run mark.
2. Change this removal in the same file so that it looks for the run network only when it can exist.
3. Add a unit test with a fake `docker` program that records the commands, so that the number and the order of the commands are checked without Docker.

**Result**
- Run with no Docker daemon: 3 commands → 2 commands. Run with a Docker daemon: 5 commands → 4 commands. The containers, the volumes, and the network are removed as before.

**No change**
- The start of a workspace, the list of orphan workspaces, the simulated runner, and the cleanup at the start of the factory. The decision "`remove` deletes the workspace, the sidecar, and the network" in `docs/DECISIONS.md` stays.

**Risks and assumptions**
- Assumption: a workspace with no Docker daemon is only on the default Docker network "bridge".
- Risk: an orphan network with no container is still found, because the network search runs when no container is found.

## Goal

`DockerRunner.remove` sends only the Docker commands that are necessary to remove all containers, volumes, and the network of a run.

## Current behavior

`DockerRunner.remove(ws)` in `apps/factory/src/runner/docker.ts` (lines 219-225):

1. `docker rm --force --volumes <ws.id>`.
2. `removeRun(ws.runId)`:
   - `docker ps --all --quiet --filter label=ai-factory.run=<runId>`.
   - `docker rm --force --volumes <ids>` if the list is not empty.
   - `docker network ls --quiet --filter label=ai-factory.run=<runId>`.
   - `docker network rm <nets>` if the list is not empty.

The workspace container has the label `ai-factory.run=<runId>` (see `start`). Thus step 1 is not necessary.

Command counts now:

| Run | Commands |
|---|---|
| No `docker: true` | `rm`, `ps`, `network ls` = 3 |
| `docker: true` | `rm`, `ps`, `rm` (sidecar), `network ls`, `network rm` = 5 |

`removeRun` is also called from `start` when the start fails. `main.ts` calls `remove` for each orphan from `listOrphans`. For a network with no container, `listOrphans` gives a workspace with the network name as `id`. Now `remove` sends `docker rm <network name>` and ignores "No such container".

## Required behavior

- `remove(ws)` calls only `removeRun(ws.runId)`. It sends no `docker rm <ws.id>`.
- `removeRun` gets the containers of the run and their networks in one `docker ps` command.
- `removeRun` looks for the networks of the run only if it found no container, or if a found container is on a network that is not `bridge`.

```mermaid
flowchart TD
  A[remove ws] --> B[removeRun runId]
  B --> C["docker ps --all --filter label --format ID and Networks"]
  C --> D{containers found?}
  D -- yes --> E[docker rm --force --volumes ids]
  D -- no --> G
  E --> F{a container on a network other than bridge?}
  F -- yes --> G[docker network ls --filter label]
  F -- no --> Z[end]
  G --> H{networks found?}
  H -- yes --> I[docker network rm nets]
  H -- no --> Z
  I --> Z
```

## Requirements

- R1. `DockerRunner.remove(ws)` sends no `docker rm` command with only `ws.id` as the target. It calls `removeRun(ws.runId)` and nothing else.
- R2. `removeRun` gets the container IDs of the run with one `docker ps --all --filter label=ai-factory.run=<runId>` command. The output format gives the ID and the networks of each container (`{{.ID}}\t{{.Networks}}`).
- R3. If `removeRun` finds containers, it removes all of them with one `docker rm --force --volumes <ids>` command. It ignores "No such container" as now. Another error causes an exception as now.
- R4. `removeRun` sends `docker network ls --quiet --filter label=ai-factory.run=<runId>` only if (a) it found no container, or (b) one or more found containers are on a network that is not `bridge`.
- R5. If the network search finds networks, `removeRun` removes them with one `docker network rm` command. It ignores "No such network" and "not found" as now.
- R6. A run with no `docker: true` sends exactly 2 Docker commands for `remove`: `ps` and `rm`.
- R7. A run with `docker: true` sends exactly 4 Docker commands for `remove`: `ps`, `rm`, `network ls`, `network rm`. The workspace, the sidecar with its volume, and the network are removed.
- R8. `remove` of an orphan network (a workspace from `listOrphans` with a network name as `id` and no container) removes the network. It sends `ps`, `network ls`, and `network rm`, and no `docker rm`.
- R9. The calls of `removeRun` in `start` (failure of the sidecar or of the workspace start) still remove the network and the sidecar.
- R10. `docker-dind.test.ts` and `docker-agent.test.ts` pass when Docker is available.

## Design

File: `apps/factory/src/runner/docker.ts`.

1. `remove(ws)`: replace the body with `await this.removeRun(ws.runId);`. Update the JSDoc: it removes all containers and the network with the label of the run.
2. `removeRun(runId)`:
   - `ps`: `this.must(['ps', '--all', '--filter', filter, '--format', '{{.ID}}\t{{.Networks}}'])`. Split the output into lines, and each line at the tab. `{{.Networks}}` is a comma-separated list of network names.
   - `ids` = the first fields. `needNetworkLookup` = `ids.length === 0 || rows.some(([, nets]) => nets.split(',').some((n) => n.trim() !== '' && n.trim() !== 'bridge'))`.
   - Keep the `rm` code and the error handling as now.
   - Run the `network ls` and `network rm` part only when `needNetworkLookup` is true.
3. Keep the comment in `listOrphans` ("remove of a workspace also removes the network of its run"). It stays true.

No change in `types.ts`, `simulated.ts`, `main.ts`, or `activities.ts`. No new field in `Workspace`: the network check uses data from the `ps` command that is already sent.

No pipeline setting changes, so `docs/PIPELINE.md` does not change. No new decision: the `remove` behavior in `docs/DECISIONS.md` stays the same.

## Tests

New unit test file `apps/factory/test/docker-remove.test.ts`. It does not need Docker.

- Make a temporary folder with an executable script `docker`. The script appends its arguments as one line to a log file. It prints a fixed output for `ps` and `network ls` from files that the test writes, and exits 0.
- Construct `new DockerRunner('test', 'local', 1, { ...process.env, PATH: `${dir}:${process.env.PATH}` })`.
- Case 1 (R1, R2, R3, R6): `ps` prints `abc123\tbridge`. Expect the log to be exactly `ps ...` with the `--format` option and `rm --force --volumes abc123`. No `network` line.
- Case 2 (R4, R5, R7): `ps` prints `ws1\tfactory-7-abcd1234` and `dind1\tfactory-7-abcd1234`. `network ls` prints `net1`. Expect `ps`, `rm --force --volumes ws1 dind1`, `network ls ...`, `network rm net1`, in this sequence.
- Case 3 (R8): `ps` prints nothing. `network ls` prints `net1`. Expect `ps`, `network ls`, `network rm net1`, and no `rm` line.
- Case 4 (R3): the `rm` command exits 1 with "Error: No such container: abc123". Expect no exception. With another stderr text, expect an exception.

Existing integration tests (R7, R9, R10): run `pnpm vitest run apps/factory/test/docker-dind.test.ts apps/factory/test/docker-agent.test.ts` (or the factory test script). They are skipped when Docker or the image `factory/agent-base:1` is not available. The dind test already checks that no container and no network with the run label stay after `remove`.

Also run the type check and the full unit test suite of `apps/factory`.

## Out of scope

- A change of `start`, `startDind`, or `listOrphans`.
- A new field in `Workspace` that tells if the run has a sidecar.
- Removal of named volumes (build caches). They stay on the runner host as now.
- Parallel removal of the orphans in `main.ts`.
