# MCP server

The MCP server `@kuca.dev/ai-factory-mcp` (`apps/mcp`) is a separate service. It lets a coding agent (Claude Code, Copilot CLI, Cursor) read the factory. It is a client of the API of the factory: it has no database, no mount, and no secret of its own.

## Tools

The server has six read-only tools:

| Tool | Result |
|---|---|
| `factory_tasks` | A list of tasks: the live tasks first, then the finished tasks. |
| `factory_task` | One task, with the spec, the runs, and the log. |
| `factory_status` | The queue, the runners, the repositories, and the flow. |
| `factory_repo_checks` | The checks of one repository and its last environment check. |
| `factory_run_log` | The last lines of the log of one run. |
| `factory_task_failure` | Why a task failed: the error, the failed run, the findings, and the baseline result. |

Ask the agent, for example, "why did PROJ-123 fail?".

### `factory_tasks`

| Parameter | Value |
|---|---|
| `query` | Text in the title, the issue key, or `repo#key`. |
| `repo` | The repository as `owner/repo`. |
| `status` | `active` (default), `waiting_human`, `failed`, `done`, or `all`. |
| `kind` | `task`, `epic`, or `story`. |
| `limit` | The tasks of one call, 1 to 50. Default 20. |
| `cursor` | The `nextCursor` of the last call. Use it to get the next tasks. The list can change between the calls. |

### `factory_task`

| Parameter | Value |
|---|---|
| `ref` | The task: a task id, a dashboard URL (`<host>/tasks/<id>`), `owner/repo#42`, a GitHub PR URL, or an issue key such as `PROJ-123`. |
| `include` | The parts: `summary` (default), `spec`, `plan`, `findings`, `runs`, `questions`, `stories`. |
| `log` | Reads the log of one run: `run` (the run id, default the newest run), `tail` (the last lines, 1 to 500, default 100), `grep` (plain text, not case-sensitive), and `full` (the [full log](#short-and-full-log), default `false`). |

The summary tells why a person must act and gives the last error.

### `factory_status`

| Parameter | Value |
|---|---|
| `include` | The parts: `queue` (default), `runners`, `repositories`, `flow`. |
| `period` | The start of the period of `flow`, for example `7d` or `2026-01-01`. The forms are the same as on the [Reports page](USAGE.md#reports-page). |

### `factory_repo_checks`

| Parameter | Value |
|---|---|
| `repo` | The repository as `owner/repo`. |

It gives each check with its status and detail. It gives each step of the last environment check with the exit code, the time, the end of its log, and the `command not found` lines.

### `factory_run_log`

| Parameter | Value |
|---|---|
| `ref` | The task, in the same forms as in `factory_task`. |
| `run` | The run id. Default: the newest run of the task. |
| `tail` | The last lines, 1 to 500. Default 100. |
| `grep` | Plain text, not case-sensitive. Only the lines with this text count. |
| `full` | `true` gives the [full log](#short-and-full-log). Default `false`. |

The tool reads the log of an active run from the database, and the log of a finished run from the object store.

### Short and full log

The short log is the default. It is a quick view of the run and costs few tokens. It gives one line for each event: a tool call shows only the name of the tool, a tool result shows only the first line of the output, and a line has a limit of 500 characters.

Use `full` to see what the agent did, together with `grep` or a small `tail`. In the full log:

- One event is one element of `lines`. A text keeps its new lines and has no limit of 500 characters.
- A tool call shows the name and the input, for example `tool Bash: pnpm test`.
- A tool result shows the full size of the output and all the stored output, for example `result Read (48210 chars): ...`. The factory stores at most 2000 characters of an output and 1000 characters of an input.
- A line of a subagent starts with `[subagent]`. Only Claude Code gives this data.
- The line `run finished` shows the tokens of the run: input, cache write, cache read, and output. The input includes the cache write. A cache write that the agent does not give is not shown.

`grep` and `tail` apply to the full text. The answer has a limit of 100000 characters. Over it, the oldest events are left out, and `omitted` tells how many. The newest event is always there.

A run from before this log form shows its inputs and outputs, but no size, no subagent mark, and no cache write. A factory that is older than the MCP server gives only the short log, and `factory_run_log` tells this.

### `factory_task_failure`

| Parameter | Value |
|---|---|
| `ref` | The task, in the same forms as in `factory_task`. |

It gives the failed step, the error, the reason why a person must act, the newest failed run, the findings of the newest round, and the baseline result. The baseline result is the result of the check on the base commit of the newest spec version. It is `unknown` when the task has no spec, the factory did not check this commit, or the check did not run. For a task that did not fail, the tool tells this and gives the same data.

The three new tools only read. The factory hides the values of its known secrets in their answers. The factory allows 60 calls per minute for each user or token to these three tools. Over this limit, a tool answers "The factory answered 429". Wait and try again.

## Token

The server calls the API of the factory with your API token. In the `oidc` mode, make a token on the page "API tokens" of the dashboard (see [API tokens](USAGE.md#api-tokens) in USAGE.md). The token is read-only and sees only its repositories. In the `none` mode, the factory does not check the token. But over HTTP, the server still needs an `Authorization` header: send any Bearer value, for example `Bearer none`. With no header, the server answers 401. Over stdio, you need no token in the `none` mode.

## Connect with stdio

With stdio, the agent starts the server on its computer:

```sh
claude mcp add ai-factory --env FACTORY_URL=http://127.0.0.1:8080 --env FACTORY_TOKEN=aif_... -- npx -y @kuca.dev/ai-factory-mcp
```

## Connect with HTTP

`pnpm run up` starts the service `mcp` of `compose.yaml` on `127.0.0.1:8090`. Set `FACTORY_MCP_PORT` to use a different port. The service has no token: the client sends its token in each request. A request with no `Authorization` header gets 401, also in the `none` mode.

```sh
claude mcp add --transport http ai-factory http://127.0.0.1:8090/mcp --header "Authorization: Bearer aif_..."
```

The service answers `POST /mcp` and `GET /health`. The Helm chart `charts/ai-factory` also installs the server (see [charts/ai-factory/README.md](../charts/ai-factory/README.md)).

For remote access, put a reverse proxy with TLS in front of `/mcp`, and set `MCP_ALLOWED_ORIGINS` (a comma list of origins) in `compose.override.yaml`. A request with no `Origin` header (a CLI client) always passes this check.

## Environment variables

`ai-factory-mcp --help` shows all variables.

| Variable | Transport | Value |
|---|---|---|
| `FACTORY_URL` | both | The address of the factory, for example `http://127.0.0.1:8080`. Required. |
| `FACTORY_TOKEN` | stdio | The API token (`aif_...`). |
| `MCP_HOST` | HTTP | The listen address. Default `127.0.0.1`. |
| `MCP_PORT` | HTTP | The listen port. Default `8090`. |
| `MCP_ALLOWED_ORIGINS` | HTTP | A comma list of the permitted `Origin` values. With no list, only a request with no `Origin` passes. |

See [MCP server](DECISIONS.md#mcp-server) in DECISIONS.md and [SECURITY.md](../SECURITY.md).

## Release

A release publishes `@kuca.dev/ai-factory-mcp` to npmjs.com with trusted publishing: the package on npmjs.com has a trusted publisher with this repository and the workflow `release.yml`. The workflow needs no npm token.
