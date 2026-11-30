# Where the work runs

<ArchDiagram name="runtime" alt="The factory, the Temporal server, and PostgreSQL are separate processes. The factory keeps the Git mirrors, talks to GitHub and Jira, and starts agent containers on runners." />

## Processes

- The factory is a Node.js process. It serves the dashboard and is a Temporal worker: it runs the workflows and the activities.
- The Temporal server is a separate process. It keeps the workflow history and the task queues. The factory connects to it through gRPC (`TEMPORAL_ADDRESS`).
- PostgreSQL is a separate service. The factory keeps the tasks, the specs, and the runs in it. The Temporal server keeps its data in it too.
- `compose.yaml` starts all three on one host only to make the start easy. Each one can run on a different host.

## Rules

- Only the factory talks to GitHub and Jira. The agent container gets no GitHub token.
- The code goes into the container and out of it as a git bundle, through `docker cp`. The factory shares no folders with a container. So a local runner and a remote runner work the same.
- Each run gets its own container. The agent is Claude Code or Copilot CLI.

## Runners

| Runner | Setting |
|---|---|
| Local Docker | `host: local` |
| Remote Docker | `host: ssh://user@host`. The host needs only Docker and an SSH account. |
| Azure VM on demand | `power: { provider: azure-vm, ... }`. The factory starts the VM for a run and deallocates it after `idleMinutes` with no runs. |

A repository uses only a runner that has all labels in its `runsOn`. An empty `runsOn` matches no runner: the run waits with "No runners".
