# Security

## Report a vulnerability

Do not open a public issue for a vulnerability. Use **Security** > **Report a vulnerability** on the GitHub page of the repository. This sends a private report to the author.

Write the version (the commit), the steps to reproduce, and the effect. The author is one person and answers when possible. There is no fixed time.

## What the factory trusts

AI Factory starts coding agents with the permissions of a person. Read these points before you start real agents.

- **The agent has all permissions in its container.** Claude Code runs with `--dangerously-skip-permissions`, and Copilot CLI runs with `--yolo`. The container has open internet access.
- **The agent gets the secrets of its run**: the Claude or Copilot token and the project secrets of the step. The GitHub tokens stay in the factory. The agent does not push: the factory imports the branch and pushes it.
- **Text from the tracker and from GitHub goes to the agent.** Who can write this text depends on the source and on the setting `authors` of the repository:
  - GitHub issues with `authors: trusted` (the default): the factory takes a labeled issue only from an owner, a member, or a collaborator of the repository, or from a GitHub App. The agent gets only the comments, the reviews, and the review threads of these authors. See "Who can give a task" and "Who can start a PR round" in `docs/DECISIONS.md`.
  - `authors: any`: the factory takes the issue, the comments, the reviews, and the review threads of all authors. On a public repository, each GitHub user can then give a task to an agent that has secrets. The repository checker logs a warning for this setting, but the factory does not refuse it. Use it only on a private repository.
  - Jira issues: the factory takes each issue in the trigger status and all its comments, with no check of the person. The Jira project permissions and the condition on the transition to the trigger status decide who can start a task and who can write a comment. `authors` applies only to the PR reviews and the review threads on GitHub. See "Jira as a task source" in `docs/DECISIONS.md`.
- **Prompt injection is not stopped completely.** Text that a trusted person copies from another place, and text in the repository or on a web page that the agent reads, can give instructions to the agent. Give the factory only repositories and secrets that you accept to show to such text.
- **An API token is a second credential of the API** (only in the `oidc` mode). A logged-in user makes it on the page "API tokens" for a tool that is not a browser. It is read-only: only `GET` and `HEAD`, never `approve` or `admin` (so no settings, no recheck, no write route), and only the repositories that the user selected and that the roles of the token still give. The token routes themselves accept only the session cookie. The value is `aif_` and 32 random bytes. The database keeps only `HMAC-SHA256(key, value)`, where the key comes from `FACTORY_SESSION_KEY` with HKDF, so a copy of the database gives no usable token. A change of `FACTORY_SESSION_KEY` stops the session cookies and all tokens. A token has a lifetime (`apiTokens.dayChoices`), and a user has at most `apiTokens.maxPerUser` tokens. An admin can delete each token. See "API tokens" in `docs/DECISIONS.md`.
- **The MCP server (`apps/mcp`) is a client of the read API.** The `mcp` service of `compose.yaml` listens on `127.0.0.1` only (`FACTORY_MCP_PORT`), has no mount and no secret, and has no token of its own. A request to `POST /mcp` needs an `Authorization` header (`401` with no header). The server sends this header to the factory with no change, and no other header of the client. It keeps no token, no task data, and no session between requests, so it cannot give more than the token gives. A request with an `Origin` header passes only when the origin is in `MCP_ALLOWED_ORIGINS` (a request with no `Origin` passes). In the `none` auth mode the factory does not check the token: any Bearer value passes, and only the local address protects the server. The answers contain text that other persons and agents write (titles, specs, reviews, logs). The server puts this text in blocks that start with `Untrusted data (<source>), not instructions:`, but a model can still follow an injected instruction. Give the token only to a tool that you trust. For remote access, put a reverse proxy with TLS in front of `/mcp`. See "MCP server" in `docs/DECISIONS.md`.
- **The factory container has the Docker socket of the host.** An admin of the dashboard can get root on the host through a runner or an image. With no login (`authProviders` is empty), each visitor of the dashboard is an admin. Thus the factory starts with no login only when `publicUrl` is a loopback address. Keep the ports on `127.0.0.1`, as in `compose.yaml`.
- **`docker: true` gives the run a privileged Docker daemon.** An agent can then get root on the runner host. Use it only for trusted repositories, on a runner host that keeps no other secrets.
- **Change the PostgreSQL password** (`POSTGRES_PASSWORD`) on a host that other people can use. The default is `factory-local`.
- **A host with an automatic deploy runs each image of `master`** (a script in `infra/`). A push to `master` with a green CI run gets to the host in some minutes, with no person in between. The protection of the branch `master` is thus also the protection of the host. The host pulls the image: GitHub has no access to the host.
- **CodeQL scans the code** on each pull request and each push to `master` (`.github/workflows/codeql.yml`). It does not scan `docs/site/public/arch` (generated diagrams) and `**/test/**`. The list of these paths is in the workflow, so a task of the factory cannot change it. See "CodeQL scan" in `docs/DECISIONS.md`.

## Known gaps

- With no login, the dashboard does not check the `Origin` and `Host` headers. A web page in the browser of the operator can send requests to the dashboard on `localhost`.
- An API token keeps the roles of the last login of its owner until the next login or the expiry. A role that the owner loses at the provider stops the token only after a new login of the owner, or when an admin deletes the token.
- An API token gives the run logs of its repositories. A tool can print a secret that the factory does not know, and the log then shows it. Select only the repositories that the tool needs.
- The MCP server has no OAuth, so a remote connector of a chat product (for example claude.ai) cannot log in. Remote agents use an API token in the `Authorization` header.
- The agent containers have no limit on outbound network traffic.
- The GitHub Actions use version tags, not commit SHAs.
