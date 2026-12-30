# Where the work runs

<ArchDiagram name="runtime" alt="The factory, the Temporal server, and PostgreSQL are separate processes. The factory keeps the Git mirrors as a cache, keeps the task branches, the logs of finished runs, and the screenshots in an object store, keeps the logs of active runs in PostgreSQL, talks to GitHub and Jira, and starts agent containers on runners. The MCP server reads the API of the factory." />

## Processes

- The factory is a Node.js process. It serves the dashboard and is a Temporal worker: it runs the workflows and the activities.
- The Temporal server is a separate process. It keeps the workflow history and the task queues. The factory connects to it through gRPC (`TEMPORAL_ADDRESS`).
- PostgreSQL is a separate service. The factory keeps the tasks, the specs, the runs, and the logs of active runs in it. The Temporal server keeps its data in it too.
- The object store keeps the task branches, the logs of finished runs, and the screenshots. The Git mirrors are a cache. The store is the data volume (the default), an Azure Blob container, or an S3 bucket. See [Object store](/reference/configuration#object-store).
- The MCP server is a separate service. It gives MCP clients read access to the API of the factory, with the token of the user. See [MCP server](/reference/mcp).
- `compose.yaml` starts all of them on one host only to make the start easy. Each one can run on a different host.

## Rules

- Only the factory talks to GitHub and Jira. The agent container gets no GitHub token of a repository. The only exception is the Copilot token for Copilot CLI: a fine-grained personal access token with only the account permission "Copilot Requests".
- The code goes into the container and out of it as a git bundle, through `docker cp`. The factory shares no folders with a container. So a local runner and a remote runner work the same.
- Each run gets its own container. The agent is Claude Code, Copilot CLI, or OpenCode.
- An environment can give the text of a Dockerfile in place of an image. The runner then builds the image on its host before the run.
- The agent calls the API of its model provider: Anthropic for Claude Code, GitHub Copilot for Copilot CLI. OpenCode calls the provider of its model, for example Anthropic, OpenAI, Google, or OpenRouter.

## Runners

| Runner | Setting |
|---|---|
| Local Docker | `host: local` |
| Remote Docker | `host: ssh://user@host`. The host needs only Docker and an SSH account. |
| Azure VM on demand | `power: { provider: azure-vm, ... }`. The factory starts the VM for a run and deallocates it after `idleMinutes` with no runs. |
| AWS VM on demand | `power: { provider: aws-ec2, ... }`. The factory starts the EC2 instance for a run and stops it after `idleMinutes` with no runs. |

A repository uses only a runner that has all labels in its `runsOn`. An empty `runsOn` matches no runner: the run waits with "No runners".

The factory checks the free disk space of a Docker host before a run. It removes old images and caches when there is too little space. If this is not sufficient, the host gets no new runs.
