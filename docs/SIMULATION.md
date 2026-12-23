# Simulated agent

The simulated agent (`agent: simulated`) and the simulated runner (`sim-1`) write test events and start no containers. They need no Claude token and no agent image. Use them for tests and to try the factory: see [Quick start with the simulated agent](../README.md#quick-start-with-the-simulated-agent) in README.md.

- A repository for the simulation needs `runsOn: [sim-1]` in `factory.yaml`. The default `runners` list of `factory.defaults.yaml` has only the runner `sim-1` (`type: simulated`).
- `simulation.stepSeconds` in `factory.yaml` is the average time of one simulated step, in seconds. The default is 12.

```yaml
# factory.yaml
simulation:
  stepSeconds: 3
```

## The `sim` block

The simulated agent, the simulated check, and the simulated PR review read one `sim` block in the issue text. Each line is `key: result` or `key: [result, result, ...]`. `#` starts a comment.

````md
```sim
spec: [questions, ok]
code: [fail, ok]
review: [changes, changes, approve]
check: [fail, ok]
```
````

Each key has an index. The result at the index applies. When the list is shorter, the last result applies again. A key with no line gives the default.

| Key | Results | Index | Default |
|---|---|---|---|
| `plan` | `task`, `epic` (3 stories), `bigplan` (5 stories), `questions` (3 stories and the questions of the spec outcome `questions`) | attempt of the plan step − 1 | `task` |
| `spec` | `ok`, `questions`, `mermaid` (a diagram that is not correct), `fail` | attempt of the spec step − 1 | `ok` |
| `code` | `ok`, `fail`, `blocked` (until the spec has R5 or you give an instruction), `needs_repos` (the agent asks for another repository) | attempt of the code step − 1 | `ok` |
| `review` | `approve` (or `ok`), `changes` (a blocking finding) | round | `approve` |
| `qa` | `approve` (or `ok`), `changes` (a blocking finding) | round | `approve` |
| `check` | `ok`, `fail` (the pipeline must have a `check`) | round | `ok` |
| `pr` | `none`, `prreview`, `prspec`, `prreply` | 0 | `none` |
| `merge` | `clean`, `dirty` (the simulated PR has a conflict with its base branch while it is in `pr_ready`) | 0 | `clean` |
| `ci` | `pass`, `fail`, `pending` (the simulated PR has a passed, a failed, or a pending check `build`) | 0 (the first head commit); after a CI round, `pass` unless the list has more than one item | `pass` |

The keys `pr`, `merge`, and `ci` have an effect only when the task has no real PR, that is with `github.write: false` in `factory.yaml`. With a real PR, the factory reads the reviews and the merge state from GitHub.

An error in the block (unknown key or result, empty list, duplicate key, a line with no `:`, a second block) fails the agent step with the line of the error.

The markers are short forms of the same lines. A marker is `sim:` and lowercase letters. An unknown marker has no effect. Two markers for the same key join: `sim:blocked sim:fail` is `code: [blocked, fail, ok]`. A key of the block replaces the markers for the same key.

| Marker | Same as |
|---|---|
| `sim:fail` | `code: [fail, ok]` |
| `sim:specfail` | `spec: [fail, ok]` |
| `sim:blocked` | `code: blocked` |
| `sim:needsrepos` | `code: [needs_repos, ok]` |
| `sim:review` | `review: [changes, approve]` |
| `sim:loop` | `review: [changes]` (a draft PR at the round limit) |
| `sim:qa` | `qa: [changes, ok]` |
| `sim:questions` | `spec: [questions, ok]` |
| `sim:mermaid` | `spec: [mermaid, ok]` |
| `sim:check` | `check: [fail, ok]` |
| `sim:epic` | `plan: epic` |
| `sim:bigplan` | `plan: bigplan` |
| `sim:planquestions` | `plan: [questions, epic]` |
| `sim:prreview`, `sim:prspec`, `sim:prreply` | `pr: prreview`, `pr: prspec`, `pr: prreply` |
| `sim:conflict` | `merge: [dirty]` (the badge "Conflict with main", or with the epic branch for a story) |
| `sim:cifail` | `ci: [fail]` (the simulated PR fails its first head commit, so the task runs a CI round and then has passed checks; a PR round gets the failed check `build` with a summary and the annotation `src/index.ts:12`, and the passed check `lint`) |

The simulated epic plan writes the script of the epic, with no `plan` line, as a `sim` block in the body of each story.

The simulated translator fails for a text that contains `sim:translation-fail`. Do not write `sim:fail-translation`: it contains the marker `sim:fail`.

## Markers for the environment check

The environment check (see [Usage](USAGE.md)) has no issue, so it has no `sim` block. The simulated runner reads two markers in the text of the scripts of the repository:

| Marker | Where | Result |
| --- | --- | --- |
| `sim-env:prepare-fail` | the prepare script | exit code 2, and the line `sh: 3: pnpm: command not found` |
| `sim-env:check-fail` | the check script | exit code 1, and the failed-test lines of the simulated check |

With no marker, all steps pass.

In an [onboarding run](USAGE.md#onboarding-run), the first check script of the simulated agent has the marker `sim-env:check-fail`. After a failed smoke report, its script has no marker. Thus the run passes in the second round, and `onboarding.maxRounds: 1` gives a draft PR.

## Make test issues with `sim:seed`

`apps/factory/sim-scenarios.yaml` is a catalog of test cases for the simulated agent. Each scenario has a name, a title, a description, and a `sim` block. One command makes a GitHub issue for each scenario:

```sh
pnpm sim:seed --repo owner/repo [--label factory-dev] [--dry-run] [scenario...]
```

- With no scenario name, the command uses all scenarios. With names, it uses only these, in the given order.
- `--label` is the label of the issues. The default is `factory-dev`. The label must exist in the repository: the command does not make it.
- `--dry-run` prints the issues and does not call `gh`.
- The command runs `gh issue create` with your account. Install `gh` and run `gh auth login` first. The factory token is not used. A failed creation stops the command; the issues that it made before stay.
- The title is `sim: <title>`. The body is the description and a fenced `sim` block.

| Scenario | Test case |
|---|---|
| `simple` | A task goes to a PR. |
| `epic` | The plan is an epic. |
| `spec-questions` | The spec asks questions, then passes. |
| `review-rework` | The review requests changes one time, then approves. |
| `review-loop` | The review always requests changes: a draft PR. |
| `epic-rework` | An epic with one review rework. |
| `pr-review-code` | A PR review asks for a code change. |
| `pr-review-spec` | A PR review asks for a spec change. |
| `pr-review-reply` | A PR review needs only a reply. |
| `flaky` | The spec, the code, and the check fail one time. The `check` line has an effect only when the pipeline has a project check. |
