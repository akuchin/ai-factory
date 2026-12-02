# AI Factory: decisions and open questions

Date: 2026-11-13. Status: stage 3 complete. Stage 4 is next.

## Goal

AI Factory is a tool that moves a task from a tracker issue to a pull request (PR).
It starts coding agents on remote machines and updates the task status.

The project starts as a pet project. The author plans to propose it for the main work project later.

## Decisions

### Task source

- The first version reads GitHub Issues.
- Only the label `factory` on the issue starts a task. Only a person with write access to the repository can add a label.
- The agent uses a GitHub token that has access to one repository only. Since 2026-11-17 the token is an installation token of a GitHub App or a fine-grained token. See "GitHub App access".
- The factory polls GitHub in the first version. A webhook needs a public address.
- Jira is a second task source. See "Jira as a task source".

### Agent

- The agent is Claude Code in headless mode (`claude -p`).
- The first version uses the Claude Code subscription of the author. The command `claude setup-token` gives a token for remote machines.
- The agent and the model provider are configuration, not code. The planned change is to GitHub Copilot or Azure AI Foundry.
- The code has an `Agent` interface. Claude Code is the first implementation. Copilot CLI is the second one (2026-11-16). See "Copilot CLI agent".
- Azure AI Foundry changes only the model provider. Claude Code stays the agent.
- GitHub Copilot is a different agent. It needs a second implementation of the `Agent` interface. The class `ContainerAgent` has the file and Git flow of a run. Claude Code and Copilot CLI give only the command line and the parser of the output.
- The `Agent` interface defines one event format for logs, cost, and results. The Claude Code implementation converts `--output-format stream-json` to this format. The dashboard reads only this format.
- The credentials are a setting. A change from a subscription token to an API key needs no code change.

Caution: all parallel tasks share the subscription limits.

Confirmed on 2026-11-13 from the Claude Code legal page:

- A person can use a personal subscription with the unmodified Claude Code program for their own work. This applies to the pet project.
- The subscription limits assume ordinary use by one person. Many parallel agents on one subscription can go above this use.
- A tool cannot send the work of other people through the subscription of one person.
- A tool cannot collect or keep the Claude account credentials of its users.
- For a team, the permitted methods are an API key or a cloud provider, for example Microsoft Foundry. The organization that owns the key pays for the use.

Result: the corporate version uses an API key or Microsoft Foundry, not subscriptions. For a final answer about a specific case, ask Anthropic sales.

Confirmed on 2026-11-13: Claude Code supports Microsoft Foundry. The setting `CLAUDE_CODE_USE_FOUNDRY` starts this mode. The login is an API key or Microsoft Entra ID.

### Human in the loop (HITL)

HITL means that a person approves a step before the agent continues.

1. The agent writes the spec. The factory saves it in the database as version 1.
2. The factory adds a comment with a dashboard link to the issue. The comment tells the person that the spec waits for review.
3. The dashboard shows the spec. The person adds comments to the spec in the dashboard.
4. The agent changes the spec after each review. The factory saves each change as a new version.
5. The person approves the spec in the dashboard.
6. The agent writes the code and the tests. A review agent and a QA agent check the result. Then the runner opens a PR. No person takes part in this step. The section "Code step with review and QA" gives the rules.
7. A person approves the PR in GitHub before the merge.

Chat or email notifications come later.

The author selected the dashboard for spec comments. A draft PR in GitHub was the alternative.

The factory database keeps the spec versions and the comments. Each comment points to one spec version.

After the approval, the factory commits the approved spec as a file to the task branch. The PR then contains the spec and the code.

### Spec approval with open questions

Date: 2026-11-17. Status: decision. Stage 1 of the plan "less waiting for a person on small issues".

The problem: on a small issue, the person is the bottleneck. The spec waits for an approval, also when the agent has no questions.

Decision: the new mode `specApproval: questions`. `manual` stays the default. `docs/PIPELINE.md` gives the rules of the mode.

- The spec agent writes the open questions to `/work/out/questions.json`. Each question has 2 to 5 options and one recommended option. An empty list means "no questions".
- The spec text follows the recommended options. So the factory can approve the spec with no new spec run when the answers are the recommended options, or when nobody answers.
- No open questions: the factory approves the spec automatically.
- Open questions: the spec waits for the answers. The dashboard shows each question with its options. The recommended option is selected at the start.
- An answer that is not the recommended option becomes a general comment: `Answer to the question "...": ...`. The agent then writes a new spec version. The usual revision run does this work.
- The timeout `questionTimeoutMinutes` is a setting. The default is 180 minutes (3 hours). After the timeout, the factory takes the recommended options and approves the spec. The answers have the mark `default`.
  - If the review has open comments at the timeout, the factory does not approve the spec. Reason: a person works on the review, and the factory must not decide in place of this person.
- A missing or incorrect questions file is not "no questions". The spec then waits for a person with no timeout. Reason: a lost file must not approve a spec.
- A version with a Mermaid error after the automatic fix waits for a person with no timeout.
- The task records how the spec was approved: `person`, `auto`, `no_questions`, or `timeout` (the column `tasks.approved_spec_by`). The dashboard and the PR show it. The PR has the section "Answers to the open questions".
- The workflow uses a Temporal timer (`condition` with a timeout). The timer continues after a restart of the factory.

The next stages: the GitHub App is in "GitHub App access", the reaction to the PR is in "PR rounds", and the triage of the review comments is in "PR review triage".

### Spec format and view

- The spec is a Markdown document.
- The spec can contain Mermaid diagrams. Mermaid is a text format for diagrams in Markdown.
- The spec starts with the section "Summary". It tells a person in plain words the problem, the idea of the solution, the main changes, what does not change, and the risks. Date: 2026-11-15.
  - Reason: a person must find a wrong approach in one minute and reject the spec before a full review.
  - The rule is in the contract part of the prompt. A repository cannot remove it with `instructions`.
- The "Summary" has fixed parts: Problem, Idea (how the solution works, without deep technical details), What the agent will do (numbered steps with a verb, the file, and the reason), Result (before → after), No change, Risks and assumptions. It explains each internal name and has no test details. Date: 2026-11-16.
  - Reason: in task 50 the free-form summary had internal names, patterns and check counts. A person could not see what the agent will do.
- The dashboard renders the Markdown and the Mermaid diagrams.
- GitHub also renders Mermaid in Markdown files. The committed spec shows the same diagrams in the PR.

Outside the review, the task page shows the first blocks of the spec up to 15 lines, a fade, and the button **More...**. The review shows the full spec. A link to a block or a comment also shows the full spec. Date: 2026-11-16.

The spec page has three modes.

- Preview: the rendered document with diagrams. This is the default mode.
- Source: the Markdown text.
- Diff: the changes between two spec versions.

Comment rules:

- The person adds a comment to a block in Preview mode, or one general comment on the whole spec in a text field. A block is a heading, a paragraph, a list, a code block, or a diagram.
- The factory saves each comment with the source line range of the block. The agent receives the exact text that the comment refers to.
- A comment on a diagram refers to the full diagram.

The factory checks the Mermaid syntax before it saves a spec version. If a diagram has an error, the agent corrects it. If the dashboard cannot render a diagram, it shows the error and the diagram source.

### Spec translation

- The factory translates each spec or plan version that waits for a review. It translates the text blocks, the agent replies, and the open questions with their options. It does not translate `code` and `mermaid` blocks.
- The translator is an interface (`Translator` in `apps/factory/src/translation/`). `SimTranslator` puts `[<lang>] ` (for example `[ru] `) before the text (after the marker of a heading, a list item, a quote, or a table, so the block check accepts it). The translator follows the main agent of the factory (`agent`), not the agent of a repository. `ClaudeCliTranslator` and `CopilotCliTranslator` (in `translation/cli/`) translate for `claude-code` and `copilot-cli`.
- The translator follows the current configuration (`liveTranslator` in `translation/select.ts`). A reload of `agent`, `claude`, `copilot`, or `translation` applies to the next translation with no restart.
- The cache is the table `spec_translations`, with the key `(block_hash, lang)`. The hash is `textHash()` of the English text. The cache is global: the same text in two tasks has one translation, and a new spec version sends only the changed blocks.
- A translated block must keep its structure: `splitBlocks()` must give one block of the same kind. A result that fails this check is not saved.
- The workflow calls the activity `translateSpec` after the state `spec_review` and before the wait, under `patched('spec-translation')`. The activity has one attempt and catches each error. A translation failure never fails the task and never waits for a person.
- `GET /api/tasks/:id/spec/:version/translation?lang=<code>` gives `hash -> text`. It translates the missing hashes on request. When the translator fails, it gives the cached part with the status 200.
- The simulated failure marker is `sim:translation-fail`. The marker `sim:fail-translation` would match the issue marker `sim:fail` (a failed code step).
- The settings are in `translation` of `factory.defaults.yaml`: the review languages (see "Review languages"), the model level, the glossary, the cost limit, and the time limit `maxSeconds`. The simulated translator does not use them.
- A CLI translator starts one short container with the `docker` command of the factory: `docker run --rm -i --init` with the image of the agent (`claude.image` or `copilot.image`). No runner takes part, so a translation does not wait for a machine to start. The credential goes as `--env NAME`, and its value is only in the environment of the `docker` process.
- The prompt (`apps/factory/prompts/translate.md`), the language, the glossary, and the JSON list `[{hash, kind, text}]` go through stdin. All blocks of one version go in one call. The agent gets no permission flags (no `--dangerously-skip-permissions`, no `--yolo`), so it cannot run commands.
- The parse is strict. The answer must be one JSON array, or one array in one fenced block. Other text makes the call fail, and the cache stays as it was. An element with a bad shape, an unknown hash, or a repeated hash is ignored, so its block stays in English.
- Claude Code has a hard cost limit (`--max-budget-usd`). Copilot CLI has a soft limit (`--max-ai-credits`): a larger cost writes a warning, and the result is used. A container that runs longer than `translation.maxSeconds` is stopped with `docker rm -f`, and the call fails.
- The spec file in Git and in the PR does not change.
- The dashboard has a switch `EN | <codes>` in the spec header, one tab for each review language of the repository. The selection is in `localStorage` (key `spec-lang`). A value that is not a review language of the task repository gives `EN`.
- In a language mode, the dashboard reads the translations of the shown version and shows the translated text in place of each text block, agent reply, and question with its options. The block identity, the line range, and the comments stay those of the English block, so a comment has the same `blockId` in the two modes.
- A text block with no translation shows English with the mark `EN`. `code` and `mermaid` blocks are always English and have no mark.
- The Changes view is always English and does not read translations.
- The dashboard does not translate the quote of the block, the own answer of a person, and the labels of the page.
- A new comment in a language mode is translated before it is saved: "Add comment" calls `POST /api/tasks/:id/comments/translate` (`{ text, lang }` gives `{ text }`, the result of `translateComment(text, lang, 'en')`). The endpoint saves nothing. It gives 503 with no translator and 502 when the translator fails or gives an empty text. The person corrects the English text and saves: `body` is English and `bodyOriginal` is the text in the language `lang`. The mode of this language shows `bodyOriginal`; the other modes show `body`.
- When the translation fails, the person can save the text untranslated (button "Save untranslated"): `body` = `bodyOriginal` = the original text and `translated = false`. The comment shows the mark "not translated". With `claude-code` or `copilot-cli` there is no translator yet, so each comment in a language mode is saved this way.
- The second attempt: in a `revise` or `replan` spec run, `collectInputs()` translates each open comment with `translated = false` just before it reads the comments. On success, the store sets the English `body` and `translated = true` (only for a row that still has `translated = false`). The retry uses the `lang` of the comment; a comment with no `lang` is skipped. On failure, the comment stays untranslated, the factory writes a warn log line, and the run continues. No new activity and no workflow patch are necessary. The agent never gets `bodyOriginal` or `translated`.
- The comment translations are not in the cache `spec_translations`.
- A failed request shows English and an error line. The review actions stay available.

### Review languages

- `translation.languages` in `factory.yaml` lists the review languages besides English: two-letter lowercase codes, not `en`, no duplicates. The default is `[ru]`. An empty list means an English review only.
- `repositories[].translation.languages` replaces the global list for one repository (no union). The other `translation` settings stay global.
- `repoLanguages(config, repo)` in `config.ts` gives the list. The activity `translateSpec`, the translation endpoint, the comment endpoints, and `TaskDetailDto.translationLangs` read it from the current configuration. A change applies after the reload. The activity reads the list when it runs, so no workflow patch is necessary.
- `spec_comments.lang` keeps the language of a comment with an original text; `null` is an English comment. The migration sets `ru` for the old rows with `body_original`, because Russian was the only language.
- A comment keeps its language when the operator removes it from the list. The retry uses it. A new comment with `bodyOriginal` needs a `lang` in the list; a comment with no `bodyOriginal` has no `lang`.
- Translations of a removed language stay in the cache.

### Runners

A runner is a machine that executes agent tasks.

- The factory starts one container for each run.
- The code has a `Runner` interface. The first implementation is a Docker runner.
- The Docker runner has a host setting. The value is the local Docker or `ssh://user@host`. Docker uses the same commands for the two values.
- At the start, the factory and all runners use the local machine of the author. A remote VM needs only a new host value.
- A remote VM needs Docker and an SSH account that can use Docker.
- Rule: the factory does not share its own folders with a container. It copies the input to the container and copies the result from the container. This rule keeps the local host and a remote host the same for the code.
- A second implementation comes later for scale. In that implementation, the runner pulls tasks from the queue.
- A runner can start and stop its VM on demand. See "Runners on demand".
- Runner labels (issue #63): a runner has a list `labels`, and a repository has a list `runsOn`. A run uses only a runner that has all labels in `runsOn` of its repository. The name of a runner is always one of its labels. A repository with `runsOn: [server]` uses only the runner `server`.
- An empty list on a repository matches no runner. A repository must opt in. After the update, an existing repository with no labels waits with "No runners" until the operator adds `runsOn`. The simulation runner is `sim-1`: use `runsOn: [sim-1]`.
- The type check stays: a real agent uses only a `docker` runner. A runner must pass the type check and the label check.
- "No runners" is a wait state, not an error. The run waits, sends heartbeats, and shows `No runners (labels: ...)` in the run log, on the board card, and on the task page. The text is in the column `runs.waiting_for` and is cleared when the run gets a slot.
- At each try to get a slot, the run reads the labels from the current configuration. A reload that changes only `runners[].labels` or `repositories[].runsOn` applies at once with no restart. All other changes of `runners` (a new runner, `type`, `host`, `slots`, `pull`, `power`) still need a restart. A run that has a slot keeps it after a change of the labels.
- Decision: the repository key of the runner labels is `runsOn`, not `labels` (2026-11-20). Reason: `labels` was near the key `label` (the GitHub issue label) and operators confused the two. `runsOn` has the same meaning as `runs-on` in GitHub Actions. The runner key stays `labels`: it is the labels of the runner. Consequence: an old `factory.yaml` with `labels` on a repository fails with a clear error (the schema is strict).
- A VM of a runner with `power` starts only for a run that the runner matches.
- Stop limit (2026-11-21, epic #75): the pool waits for the state `stopped` at most `power.stopMinutes` (default 10), like the start waits `power.startMinutes` (default 5). A VM that never reports `stopped` blocked each later start of its runner. After the limit the pool writes a log line with the last state, sets the power state `stopped`, and goes on. The next start reads the real state: it starts the VM if it is `stopped`, waits while it is `stopping`, and fails at the start limit. Each state call has the time that is left, so a call that never returns also ends at the limit. `power.pollSeconds` (default 2) is the poll interval. The three values are in `defaults.power` and a runner can override them.

### Scale

- The first version runs 3 parallel tasks.
- The design target is 100 or more parallel tasks.
- At 3 tasks, Docker runners, PostgreSQL, and the subscription token are enough.
- At 100 or more tasks, the factory needs pull runners and a paid model provider. The provider is an API key, Azure AI Foundry, or GitHub Copilot. The subscription limits are too low for this load.

### Factory configuration

The first version reads its settings from a local YAML file and from environment variables. The dashboard has a page for the text of `factory.yaml` (see "Settings page and reload of factory.yaml").

- The file `factory.yaml` lists the target repositories.
- Each repository has its own GitHub token. The file contains only the name of an environment variable. The token value stays in the environment.
- The file contains the name and the email of the Git author. The agent uses them for its commits. This setting stays until the corporate version.
- The file contains the public address of the dashboard.
- The dashboard has a "Repositories" page. It shows each repository and the result of four checks: the token is valid, the token has access, the `factory` label exists, and the `.ai-factory/` folder exists.

Example:

```yaml
publicUrl: http://localhost:8080
gitAuthor:
  name: Your Name
  email: you@example.com
repositories:
  - repo: akuchin/kknow
    tokenEnv: KKNOW_GITHUB_TOKEN
    label: factory
```

Caution: do not write a token value in `factory.yaml`. A token in a file can go to Git by mistake.

The parts of the factory do not keep a copy of the configuration. They read it from `ConfigHolder` (`apps/factory/src/config-holder.ts`) at each operation. `ConfigHolder.replace()` swaps the configuration in one step and calls the listeners in the sequence of registration. A listener error is logged and does not stop the next listeners.

- The poller and the repository checker restart their timers when their interval changes.
- After a swap, the factory updates the repository rows and checks only the new and the changed repositories.
- A new task uses the current `github.write`. A task that runs keeps the value of its start. See "Settings page and reload of factory.yaml".
- These values stay as read at the start: the runners, the Temporal settings, the listen address, the data folder, the database URL, the login providers.

### Bootstrap PR of `.ai-factory/`

A new repository has no `.ai-factory/` folder. An admin can ask the factory to open a PR that adds a start version.

- The templates are two files in the factory source: `apps/factory/templates/ai-factory/pipeline.yaml` and `check.sh`. The image contains them with the source. The code has no text of them.
- `POST /api/repositories/:owner/:name/bootstrap` starts it. `GET` on the same path gives the open PR or `null`. Only an admin can use them. The body can have an `item`: an unsaved `repositories[]` item, that the factory resolves with `parseConfigText` as after a save. The file does not change.
- The factory uses the access and the Git author of the repository, so the PR has the same author as the other PRs of the factory. It needs `github.write: true`, else the answer is `409`.
- The branch is fixed: `ai-factory/bootstrap`. It is outside the `factory/` task branches, so the cleanup of task branches never touches it. `GitHubCodeHost` writes only to this branch and to factory branches.
- One open bootstrap PR at most. A second request returns the open PR. The calls for one repository run one after the other in the process. A branch that stays after a closed PR is reset to the tip of the default branch.
- The factory never merges the PR. It never replaces files: if the default branch has `.ai-factory/pipeline.yaml`, the answer is `409`.
- The template `check.sh` exits with code 1 until the owner completes it, so that an incomplete check never passes.
- The repository check on the "Repositories" page stays red until the owner merges the PR, because a task reads `.ai-factory/` only from the default branch.
- The commit message is the PR title, with no task prefix, because no task exists.

### Settings page and reload of factory.yaml

`parseConfigText(text, env, path)` in `config.ts` checks a settings text with the same steps as the start of the factory. It gives the config, or the list of all errors. Each error has a key: the path of the value in the file (`repositories.2.label`). The key is empty for an error of the whole file. `loadConfig()` reads the file, calls it, and throws one error with a line for each error.

`SettingsService` (`apps/factory/src/settings/service.ts`) uses it. It compares the new config with `ConfigHolder.current()` and applies it with `holder.replace()`. Calls of `apply()` and `reload()` run one after the other.

- Settings that apply with no restart: all keys of the file except the restart keys.
- Restart keys: `runners`, `authProviders`, `temporal`, `publicUrl`, `simulation`. The factory makes the runners, the login, the Temporal client and worker, and the test agent one time at the start. `publicUrl` and `simulation` are also read at the start only. The listen address, the data folder, the database URL, and the session key come from the environment. A reload keeps the old values of all of them. The answer lists a changed restart key in `restart`.
- `changed` lists the keys that changed. A repository shows as `repositories.<owner/name>`.
- A text with a real agent is refused when the running factory has no `docker` runner (key `agent`). A new runner applies only after a restart.
- A new environment variable needs a restart of Docker Compose. A process cannot get new variables. `missingEnv` lists the names that the text uses and that are not set. It is a warning, except the variables that the start also needs.
- `secretEnvNames` is the union of the old and the new list. The log hides the values of new secret variables.
- An answer or a log line never contains the value of a variable.
- Only an admin can call `GET /api/settings`, `POST /api/settings/validate`, `POST /api/settings/reload`, `PUT /api/settings`, and the two history endpoints. In the mode with no login, each user can. A reload with errors gives `422`, and the configuration stays.

Save (`PUT /api/settings`, story `settings-save`):

- The body is `{ text, hash }`. `hash` is the SHA-256 that `GET /api/settings` gave. If the file has another hash now, or is missing, the answer is `409` with the current hash and nothing changes. A text with errors gives `422`.
- The save runs in the queue of `apply()` and `reload()`, so two saves with the same hash cannot both pass.
- The factory writes the text as received, so the comments stay. It writes a temporary file in the folder of `factory.yaml`, calls `fsync`, and renames it over the old file. A failure before the rename deletes the temporary file and keeps the old file and the configuration.
- The new file gets the owner and the mode of the old file. The container runs as root, and a new file would be owned by root on the host. A `chown` that fails (not root) does not stop the save.
- Docker Compose mounts the folder `./config:/config`, not the file. A mount of one file binds the inode, and a rename makes a new inode that the container does not see. An existing installation moves `factory.yaml` to `config/`.
- Before the write, the old bytes go to `history/factory.<YYYYMMDDTHHMMSSZ>.yaml` in the same folder. A name that exists gets one second more. Only the 20 newest files that match the name pattern stay. The limit is a constant, not a setting.
- `GET /api/settings/history` lists the copies, newest first. `GET /api/settings/history/:name` reads one copy. A name that does not match the pattern gives `400`, so a path cannot leave the folder.

Settings page (story `settings-page`):

- The page is `SettingsView.vue` at `/settings`. Only an admin sees the menu link. For a person who is not an admin, the page shows a message and calls no settings endpoint.
- The editor is CodeMirror 6 with `@codemirror/lang-yaml`. `YamlEditor.vue` loads it with a dynamic `import()`, so the other pages do not get larger. See "Settings page editor" in `docs/ALTERNATIVES.md`.
- "Save and apply" validates first. It shows the errors, a line diff with the loaded text, and the restart keys. A text with errors cannot be confirmed. The save sends the hash of the last load.
- `api.saveSettings()` and `api.reloadSettings()` give the `200` and `422` bodies as data and a `409` as a conflict result with the new hash. The editor text stays until the person clicks "Load the new file".
- "Load into editor" for a saved copy does not change the loaded hash, so its save is a normal save.
- The page warns before it is left with a text that is not saved.

Repository edits (epic #135, story `repo-edit-api`):

- One write path: each repository change goes through `PUT /api/settings` with the file hash. The endpoints under `/api/settings/repositories/` only prepare a text. They write nothing.
- `apps/factory/src/settings/repositories.ts` changes only the items of `repositories`. For a block list, it changes the text of the file and keeps each other byte, so the comments, the key order, and the style of the other items stay. For a missing, empty, or flow list, it uses `parseDocument()` of the `yaml` library and writes the tree. A replace drops the comments inside the old item. The comment above it stays.
- The match of `repo` names does not use the letter case.
- No `enabled` key: to stop a repository, remove it. The `history/` copies keep the old settings. A remove of a repository with tasks that are not finished is not done: the preview gives `refused` with the tasks.
- Export is "as written" (the items as they are in the file, with comments) or "resolved" (after the merge with `factory.defaults.yaml`, `defaults.repository`, and `pipelineLimits`, with `withItemDefaults()`).
- Import gives a state for each item: `identical` (deep-equal to the item as written), `changed`, `new`, or `error`. A `runsOn` label that no runner of `runners` has is an error. The import writes nothing.
- The list of App installations uses a short-lived token for all repositories of an installation, only for this list. The factory does not keep it and does not give it to the caller.
- The check of an unsaved item uses `checkRepository()` of `repo-checker.ts`, as the background checks do, and stores nothing.
- All these endpoints are only for an admin, also for an approver of the repository. The dashboard never asks for or shows the value of a secret. The diff is made on the server with the `diff` library, so the preview and the import rows use the same code.

- A task keeps `github.write` and its Git author from the start of its workflow until it ends. The poller saves the two values in the columns `github_write` and `git_author` of the task row before it starts the workflow. A saved value does not change: a second start after an error keeps the first value. A story copies the values of its epic, because its commits go to the epic branch.
- Reason: a change of the settings page in the middle of a task could push half of the work to GitHub or change the author inside one branch. The row gives the same values at each retry and replay, so the result of a task does not depend on later changes. The workflow code does not read the configuration.
- The activities get the values with `taskSettings()` (`apps/factory/src/temporal/deps.ts`). `GitHubClient.withWrite()` gives a client view with the fixed value. A task with no saved values (null, a task of an older version) uses the current configuration. The poller labels and the repository checks use the current configuration.
- `claude.models`, `copilot.models`, `claude.image`, `copilot.image`, and the images of `environments` apply from the next agent step of a running task. The container agents read their settings from `ConfigHolder` at each call.

### Project configuration

- Each target repository has an `.ai-factory/` folder.
- The file `.ai-factory/pipeline.yaml` contains the steps, the prompts, the build and test commands, and the HITL points.
- The file `pipeline.yaml` sets a maximum time and a maximum cost for each step. The factory stops a step that goes above a limit.
- A task that a label starts reads `.ai-factory/` only from the default branch. A PR cannot change the commands that run on the runners.
- The folder also defines the container image for the project, for example a JDK or a Rust toolchain.
- Skills and rules use the locations from the section "Skills for more than one agent". Developers use the same files on their machines.
- A shared repository for company templates is possible later.

### Dashboard

The dashboard is necessary for the demo. Development starts with the dashboard. It shows:

- a board of tasks by stage;
- the spec of each task, with comments and an approve button;
- the live log of each agent, in the event format of the `Agent` interface;
- the cost and the time of each task;
- stop and retry buttons;
- the state of each runner.

### Board layout

Date: 2026-11-21. It replaces the layout of 2026-11-13 with two views, "Inbox" and "Table".

The board has one view:

- "Needs you" is at the top. It shows the tasks in `spec_review`, `needs_spec_change`, `epic_blocked`, `failed` and `stopped` as small cards. A card has 4 lines: the repository, the issue number and the state; the title; the reason; the wait time and the buttons "Log" and the next action ("Review plan", "Review spec", "Decide", "Retry"). A long text gets an ellipsis and shows in full as a tooltip. When no task waits for a person, the section is not on the page.
- A table of all other tasks follows. Filter tabs select a group: "All", "In progress", "Done", "Cancelled". Each row shows the pipeline stage as a bar with 6 parts and one action button. The State cell shows an info mark when the note has more data than the state.
- A task that waits for a person is only in the cards, not in the table.

Reason: the "Inbox" view showed large cards, the lanes of "In progress", and a second table for the finished tasks. It had too much visual noise. The table shows the same data in less space.

Reason: the old board had 8 columns of the same width. Most columns were empty, and the tasks that wait for a person looked the same as the other tasks.

### Board search and pages

Date: 2026-11-21.

- Next to the filter tabs, the board has a search field and a repository menu. The search finds a part of `<repo>#<issue>` or of the title, in any case. An epic matches also when the title of one of its stories matches. The repository menu shows "All repositories" (the default) and only the repositories that the user can see (`GET /api/repositories`).
- The search and the repository filter only the table. They do not filter the "Needs you" cards. The counts of the tabs use the search and the repository.
- The table shows 25 top rows on a page. A top row is a task, or an epic with its stories. The pages show as `1 2 … n-1 n` under the table. When all rows fit on one page, the page numbers are not shown.
- The URL keeps the state of the table: `?tab=`, `?repo=`, `?q=`, and `?page=`. A change of the tab, the repository, or the search goes back to page 1.
- The data comes in two parts:
  - `GET /api/tasks/live` gives all tasks that are not finished: the tasks whose own state, or the state of their epic, is not `pr_ready`, `pr_closed`, `merged`, or `cancelled`. It also gives each story that waits for a person under a finished epic, for its card. The dashboard filters these tasks itself. Reason: these tasks are few, they change all the time, and the cards need all of them.
  - `GET /api/tasks/finished?group=&repo=&q=&offset=&limit=` gives a page of the finished top tasks (done before cancelled, the newest first), with all stories of the epics on the page. It also gives the counts of the done and the cancelled rows, and the count of all visible tasks. Reason: the finished tasks grow with no limit.
- A page shows the live rows first, then the finished rows. The dashboard calculates the offset of the finished rows from the count of the live rows on the earlier pages.
- A top task is finished or live by its own state, not by the state of its stories.
- The server takes only the tasks of the repositories that the user can view, as before. `GET /api/tasks` is removed.

### Task page layout

Date: 2026-11-21. Changed: 2026-11-23.

- The task page has two columns. A sidebar on the left shows the status and the runs. The main column shows the epic, the problems, the PR reviews, the spec or the plan, and the pipeline. The sidebar stays on the screen when the page scrolls. On a screen narrower than 960px, the sidebar goes above the main column. Reason: a person opens the task page first to see the state and the runs. The spec is long and a person reads it less often.
- The status block of the sidebar shows the state, the label, the note, the PR, the progress of the 6 stages (as on the board), the cost, the tokens, the agent time and the wall time, the step, the rounds, the checkpoint, and the branches. The note is orange when the task waits for a person and red when the task failed. It shows only the actions that the state permits (Stop, Retry, Resolve conflicts, Cancel).
- An epic shows its stories that work now in the sidebar, with links to their pages. Reason: the runs of a story are in the story task, not in the epic.
- The runs are in groups by PR round and fix round, the newest first. A running run is at the top. Each run shows the duration, the cost, a bar of its cost against the most expensive run, the agent, the model, and the summary in one line.
- A click on a run opens it in the main column, in place of the spec, with two tabs: the task (`Spec vN` or `Task`) and `Run: <step>`. The run shows the log status with the button **Open log**, the summary, and all the evidence. There is no drawer. Reason: a drawer on the right covered the evidence and, with the sidebar on the right, the list of runs.
- The URL keeps the open run (`?run=<run ID>`). The old `?log=<run ID>` also opens the run. A person goes back to the task with the task tab, the ✕ of the run tab, a second click on the same run, Esc, or the browser Back button. The page goes back to the scroll position of the task.
- **Open log** opens the log over the full window. Esc or ✕ closes the log, and the next Esc closes the run.
- The task tab has an orange dot when the task waits for a person and a run is open.

### Dashboard colors

Date: 2026-11-21.

- The dashboard has three themes: Catppuccin (Latte and Mocha), Nord (Snow Storm and Polar Night) and GitHub (Primer light and dark). Each theme has a light and a dark variant. The theme and the color mode are two separate selections.
- `style.css` sets the `--ui-*` tokens of Nuxt UI for each theme: `<html data-theme="nord">` for the light variant and `<html data-theme="nord" class="dark">` for the dark variant. The components and the YAML editor use only the tokens, so a theme changes all the page.
- GitHub is the default theme. Its values are on the bare `:root` and `.dark`, so the page has colors before the attribute is set. Reason: its light colors are almost the same as the earlier light colors of the dashboard.
- Each theme has its own `--log-*` colors. The log is dark in the light variant too.
- The text colors (`--ui-primary`, `--ui-success`, `--ui-text-muted` and the others) have a minimum contrast of 4.5:1 on `--ui-bg` and on `--ui-bg-muted`. The accents of Latte and Snow Storm are pastel colors with 1.7:1 to 4.1:1 contrast, so `style.css` mixes them with black until they have 4.5:1. Some accents of Polar Night are mixed with white for the same reason. `style.css` gives the original color in a comment.
- The user menu has the item Theme with the three themes. The browser keeps the selected theme in `localStorage` (key `theme-preset`).
- Orange replaces yellow for "needs a person". Reason: yellow text is not legible on a light background, and a yellow fill looks like a highlighter.
- The corners are square (`--ui-radius: 0`) in the Catppuccin and Nord themes.
- The GitHub theme has the radii of Primer: 6px for a button, an input, a card and an alert, 12px for a modal, a menu and a popover, and a pill for a badge, as the Primer Label. `--ui-radius: 4px` gives 6px for the `rounded-md` of Nuxt UI. The other radii are classes with the variant `github:` in the option `ui` of `vite.config.ts`. `style.css` defines the variant with `@custom-variant`. Reason: the proportions of the Nuxt UI radii are not those of Primer, and a variant keeps the radii of the other themes.
- In the GitHub theme, a card, a modal, a menu, a popover and an empty state have a 1px border, not the ring of Nuxt UI (`github:ring-0 github:border`). Reason: the ring is a 1px `box-shadow`. When the box has fractional coordinates and the screen scale is 1.6 or 2, Chrome did not draw the straight edges of a rounded shadow, and only the corners showed. Primer also uses a border.
- The boxes of the dashboard with a border (the status line, the pipeline, the runs, the spec comments, the questions, the story tables) have `github:rounded-md`.
- Biome parses the Tailwind directives in CSS (`css.parser.tailwindDirectives` in `biome.json`), because `style.css` has `@custom-variant`.
- The button `UColorModeButton` in the top bar changes the color mode. Before the first click, the color mode follows `prefers-color-scheme`. After a click, the browser keeps the selected color mode in `localStorage` (key `vueuse-color-scheme`, from `@vueuse/core`).
- A script in `index.html` sets the class `dark` and the attribute `data-theme` on `<html>` before the first paint. Reason: the Vue code starts after the first paint, so a dark page flashed white.
- Mermaid diagrams use the light or the dark theme of Mermaid by the color mode, and render again when the color mode changes. They do not use the colors of the dashboard theme.
- The YAML editor on the Settings page takes its colors from the `--ui-*` tokens. Reason: the default colors of CodeMirror are for a white background, and dark blue keys were not legible in the dark theme.
- The icons are Lucide, the icon set of Nuxt UI, as `i-lucide-*` names. The brand icons of the agents are Simple Icons (`i-simple-icons-*`).
- The top bar has the pages Board, Runners, Repositories and Reports (`UNavigationMenu`). A user menu on the right (`UDropdownMenu`) has the user name, Settings (only for an admin), Temporal, Theme and Sign out, as the user menu of the Akamai project. With no login (the mode `none` of `/api/me`), the menu has only Settings, Temporal and Theme.

### Dashboard components

Date: 2026-11-21.

- The dashboard uses only the components of Nuxt UI 4 (`@nuxt/ui`) and the classes of Tailwind CSS 4. It has no hand-made buttons, badges, tables, menus, drawers, dialogs or tooltips, and no global CSS classes. Nuxt UI works in a Vue and Vite application without Nuxt: `vite.config.ts` adds the plugin `@nuxt/ui/vite`, and `main.ts` adds `@nuxt/ui/vue-plugin`.
- Reason: the dashboard copied the look of Nuxt UI by hand (the colors, the theme button, the icons, the user menu). Nuxt UI gives the table, the badge, the card, the modal, the drawer, the menu and the tooltip with keyboard access, and the dashboard does not keep a copy of them.
- A tooltip (`UTooltip`) is dark (`bg-inverted`) and has rounded corners of 4px. A long text wraps. The theme of the tooltip is in `vite.config.ts`, so all tooltips are the same.
- A long help text with more than one sentence is a `UPopover` that opens on hover (`mode="hover"`), not a paragraph on the page. Example: "How to review" next to "Request changes" in the spec. Reason: the paragraph repeated the status line, which already says that the spec waits for a review.
- A component has a scoped `<style>` only for what the classes cannot do: the rendered Markdown of a spec, the log, CodeMirror.
- The icons of Nuxt UI come from `@iconify-json/lucide` and `@iconify-json/simple-icons` into the bundle (`icon.clientBundle.scan`). Reason: with no local collection, Iconify loads the icons from its API at run time.
- The agent of a run is an icon with a tooltip (`AgentIcon.vue`) in the run card, the run history, the log drawer and the pipeline steps. The map from the agent ID to the icon is `apps/dashboard/src/agent.ts`: `claude-code` is the Claude logo, `copilot-cli` is the GitHub Copilot logo, `simulated` is a flask. An unknown agent is shown as text, so no agent is invisible. The log line "Run started" stays text. Reason: the run lines were long, and the agent was hard to see.
- The icon scan reads `.ts` files too (`globInclude: ['**/*.{vue,ts}']`). Reason: the icon names are in `agent.ts`, and the default scan reads only `.vue` and some other files.
- `experimental.componentDetection` is on: Tailwind generates the classes only for the Nuxt UI components that the code uses. Without it the CSS was 229 KB, with it 90 KB.
- Only the Nuxt UI components are global (`components: { dirs: [] }`). The components of `src/components/` stay explicit imports.
- The plugin writes `components.d.ts` and `auto-imports.d.ts` at a build or a dev start. They are in Git, so `vue-tsc` knows the Nuxt UI components without a build. Biome does not check them.
- Each page loads as a separate chunk (`import()` in `src/router.ts`). The main JavaScript file is 227 KB (313 KB before Nuxt UI), and the CSS is 126 KB. Reason: with all pages in one file, the main file was 929 KB.
- The root element `#app` has the class `isolate`. Reason: the overlays of Nuxt UI (drawer, modal, menu) are in `body`, and without it the sticky top bar showed over them.
- The confirmations (Cancel of a task, Skip and Replan of an epic story, the save of the settings) are `UModal` dialogs, not `window.confirm`.

### User login

- The corporate version uses single sign-on (SSO). SSO lets a person use one company account for many tools.
- The dashboard connects to the providers of `factory.yaml` (for example Keycloak and Auth0) through OpenID Connect (OIDC), a standard login protocol. See "Access to repositories".
- The first version and the private demo have no login. SSH access to the server protects the private demo. Since 2026-11-25, the factory with no login starts only with a loopback `publicUrl` (see "Access to repositories").

### Spec comments and GitHub

- The factory does not copy spec comments to GitHub.
- GitHub receives the approved spec, the code, and the task status. The status is a label and a comment on the issue.
- The PR description contains a link to the task page in the dashboard. The reviewer opens the spec history from this link.
- The public address of the dashboard is a factory setting from the first version. The factory builds all links from this setting.

### Technology

- Language: TypeScript for the server and the dashboard.
- Server: Node.js.
- Workflow engine: Temporal with the TypeScript SDK.
- Database: PostgreSQL from the first version. The author changed this decision on 2026-11-13. SQLite was the first plan.
- Database migrations: the library `node-pg-migrate`. Each migration is a plain SQL file in `apps/factory/migrations/`, for example `0007_some_change.sql`. The file starts with `-- Up Migration`. The factory runs the new files at the start. The table `pgmigrations` keeps the names of the applied files. The author made this decision on 2026-11-16.
  - Reason: SQL in strings in the TypeScript code had no syntax highlight and no SQL check in the editor. The library also gives the lock, a transaction for each file, and the order check.
  - Do not change an applied file. Add a new file with the next number.
- Dashboard: Vue with the Nuxt UI components. See "Dashboard components".
- Target projects use Java, Kotlin, and Rust.
- Settings out of the code (2026-11-21, epic #75): each named default is only in `apps/factory/factory.defaults.yaml`. New top-level settings: `epicPlan.maxStories` (30, the most stories of a plan), `settingsHistory` (20, the kept versions of `factory.yaml`), and `reports.defaultFrom` (`-30 days`). `GET /api/reports/flow` uses `reports.defaultFrom` when `from` is absent and adds `fromText`, the period text that it used. The dashboard sends no `from` when the URL has none and shows `fromText`. A task with no saved pipeline takes `specPath` from the pipeline layers of the repository in the current config. A value that two parts must keep in agreement has one constant: `runner/liveness.ts` (the touch interval of the runners and the offline limit, 3 times the interval) and `temporal/heartbeat.ts` (the heartbeat interval and timeout of the activities; the workflow sandbox can import it).
- The image of the factory (2026-11-21, epic #75): `Dockerfile` has a build stage (all dependencies, the dashboard build) and a run stage (production dependencies with the frozen lock file, the source, the dashboard build). The run stage runs as root (2026-11-23). Reason: the container has the Docker socket of the host, and access to this socket gives root access to the host, so the user `node` does not make the host safer. With the user `node`, an old `factory-data` volume of root gave `EACCES` on `mkdir /data/runs/<id>`, and the mounted folders needed the owner 1000. The factory still runs the TypeScript source with `node --import tsx`, so `tsx` is a production dependency.

### Repositories

- The first target repository is https://github.com/akuchin/kknow. It has no limit on GitHub Actions.
- The first target repositories are public.
- Corporate repositories come later. They need a decision about secrets and about where the code can go.

## Proposed stages

1. Dashboard and control plane with Temporal: the factory reads issues from GitHub and shows them on the task board. A simulated runner and a simulated agent send test events. The dashboard shows live logs before the real runner exists.
2. End-to-end run: one local Docker runner, agent, live log in the dashboard, PR, status comment and label on the issue.
3. Spec phase with HITL in the dashboard and the pipeline from `.ai-factory/pipeline.yaml`.
4. Many runners, parallel tasks, limits.
5. Later: reaction to review comments and failed continuous integration (CI), Jira, pull runners, corporate secrets.

## Not in the first version

- Reaction to failed CI.
- The reaction to a "Request changes" review of the PR was here as "the factory creates a new task for the fix". On 2026-11-17 it changed: the same task does a PR round. See "PR rounds".
- Jira.
- A second agent, for example GitHub Copilot. The `Agent` interface exists from the first version. Copilot CLI was added on 2026-11-16.

## Open questions

Deferred by the author:

1. Does each task use the token of the person who started it, or one shared token? Partly closed on 2026-11-17: the shared identity of the factory is a GitHub App. See "GitHub App access". The token of the person stays open.
2. How does the factory connect a Keycloak account to a GitHub account?
3. How does a developer test a change of `.ai-factory/` before the merge?
4. Where do the secrets of corporate repositories stay, and where can the code go?

## Detailed flows and rules

Each section shows its status.

### Agent state between spec reviews

The problem: a review can take days. The agent must continue later, possibly on a different runner.

Options:

| Option | How it works | Good | Bad |
|---|---|---|---|
| A. Stateless run | Each run starts in a new container. The input is the repository, the last spec version, and the open comments. | Simple. Works on each runner. Works with each agent. | The agent examines the code again in each run. This uses time and tokens. |
| B. Session resume | The factory saves the Claude Code session file after a run. It restores the file in a new container and continues the session. | The agent keeps its full context. | Works only with Claude Code. The session file grows. The file format can change. |
| C. Stopped container | The runner stops the container and keeps it on disk until the review ends. | No change for the agent. | The task stays on one runner. A lost runner loses the state. Bad for 100 or more tasks. |
| D. Stateless run with a checkpoint | Same as option A. In addition, each run returns a checkpoint, and the factory gives it to the next run. | Runners keep no state. Each agent selects what it saves. | The interface has one more part. |

Decision: option D. A checkpoint is a notes file from the agent. The notes list the related files, the findings, and the reasons for the spec decisions. The factory keeps the checkpoint in the database and does not read its content.

Flow of option D:

```mermaid
sequenceDiagram
    participant P as Person
    participant G as GitHub
    participant F as Factory
    participant R as Runner
    P->>G: Add label "factory"
    F->>G: Poll, find the issue
    F->>R: Start container (issue text)
    R-->>F: spec v1, checkpoint v1
    F->>R: Remove container
    F->>G: Comment "spec waits for review"
    Note over P,R: Review. No container runs.
    P->>F: Comments, then "Request changes"
    F->>R: Start container (spec v1, comments, checkpoint v1)
    R-->>F: spec v2, replies, checkpoint v2
    F->>R: Remove container
    P->>F: Approve spec v2
    F->>R: Start container for the code step (spec v2, checkpoint v2)
```

First run:

1. The factory finds an issue with the `factory` label and creates a task.
2. The factory selects a free runner. The runner updates its local copy of the repository and starts a container.
3. The input of the agent is the issue text and the spec step from `pipeline.yaml`.
4. The agent examines the code. It writes two files: the spec and the notes.
5. The factory checks the Mermaid syntax. It saves spec version 1, checkpoint version 1, and the commit that the agent examined.
6. The factory removes the container. The runner is free.
7. The factory adds the comment with the dashboard link to the issue. The task status is "spec waits for review".

Review:

8. The person adds comments in the dashboard. No container runs during the review.
9. The person selects "Request changes". The factory sends all comments to the agent in one run. One comment does not start a run.

Next run:

10. The factory starts a new container on a free runner. This can be a different runner.
11. The input is the issue text, the last spec version, the open comments with their blocks, and the last checkpoint.
12. If the default branch has new commits, the input also contains the old commit. The agent examines only the changes.
13. The agent reads the notes. It changes the spec, writes a reply to each comment, and updates the notes.
14. The factory saves the new spec version, the replies, and the new checkpoint. Then steps 6 to 9 repeat.

Approval:

15. The person approves the spec. The factory starts the code step with the approved spec and the last checkpoint.

Failure:

- If a run fails or goes above a limit, the factory saves nothing from that run. The last spec version and the last checkpoint stay.
- A retry starts from the same input, so a retry is safe.

Later option: the Claude Code implementation adds the session file to the checkpoint. This gives option B with no change in the factory.

Known risk: cache.

- The model provider keeps a prompt cache for minutes, not for days. After a long review, each option pays the full price for the input. The notes keep this input small.
- The dashboard shows the tokens and the cost of each run. If the spec runs cost too much, add the session file to the checkpoint.
- The build cache stays on the runner as a volume. On one local machine, all containers share it.

### Wrong spec during the code step

Status: decision.

The agent finds the problem. The person decides.

```mermaid
stateDiagram-v2
    [*] --> Coding
    Coding --> PrReady: no blocking problem
    Coding --> NeedsSpecChange: blocking problem
    NeedsSpecChange --> SpecReview: person selects "Change the spec"
    SpecReview --> Coding: person approves the new spec
    NeedsSpecChange --> Coding: person selects "Continue" and gives an instruction
    NeedsSpecChange --> Cancelled: person selects "Cancel"
    PrReady --> [*]
    Cancelled --> [*]
```

Flow:

1. During the code step, the agent finds a conflict with the approved spec.
2. The agent applies the rule from the pipeline prompt. The result is "small difference" or "blocking problem".
3. Small difference: the spec does not define a detail, or a detail needs a small change. The agent continues. It adds the difference to a list. The PR shows the list in a "Differences from the spec" section.
4. Blocking problem: a requirement is not possible, or two requirements conflict. The agent stops.
5. Before it stops, the agent pushes its commits to the task branch. The work stays.
6. The agent writes a problem report. The report contains the requirement, the reason, the related code, and a proposed spec change.
7. The factory saves the report and the checkpoint and removes the container. The task status is "needs spec change".
8. The factory adds a comment with a dashboard link to the issue.
9. The person reads the report in the dashboard and selects one action.

Actions of the person:

- Change the spec. The agent writes a new spec version from its proposal. The usual review follows. After the approval, the code step continues on the same branch with the new spec.
- Continue. The person writes an instruction that solves the problem. The code step continues with this instruction. The PR shows the instruction in the "Differences from the spec" section.
- Cancel. The factory stops the task and changes the label on the issue. The branch stays.

Rules:

- The agent does not change an approved spec without a person.
- The person is the one who approved the spec. In the `none` login mode, this is the single user.
- A task can return to "needs spec change" a maximum of 3 times. After that, the factory stops the task and asks for a person. The limit is a setting.
- The pipeline prompt defines the difference between a small difference and a blocking problem. Each project can adjust this rule.

### Test of a configuration change

Status: deferred. The author decides later.

The rule "read `.ai-factory/` only from the default branch" blocks a test before the merge. The proposal has three parts:

1. Validation. A command checks the structure of `pipeline.yaml`. The command runs on the machine of the developer and in CI for each PR that changes `.ai-factory/`.
2. Local run. A command runs the pipeline for one issue on the machine of the developer. It uses the local files, the local Docker, and the token of the developer.
3. Manual run. In the dashboard, a trusted person starts a task and selects a branch for the configuration. The trust comes from the person, not from the PR.

### Skills for more than one agent

Decision:

- The skills stay in `.agents/skills/` as usual files. They use the `SKILL.md` format.
- The rules stay in `AGENTS.md` as a usual file.
- The repository has two symbolic links. `.claude/skills` points to `.agents/skills`. `CLAUDE.md` points to `AGENTS.md`.
- The AI Factory repository uses the same layout.
- Windows is not in scope. All servers and developer machines use Linux or macOS.

Confirmed on 2026-11-13:

- GitHub Copilot reads `SKILL.md` skills from `.github/skills`, `.claude/skills`, and `.agents/skills`.
- Claude Code reads project skills only from `.claude/skills`. It needs the link to `.agents/skills`.
- A change from Claude Code to GitHub Copilot needs no conversion of skills.

### Identity

Decision: the factory does not manage access in the private demo. The login method is a factory setting with two values.

| Value | Use | Who can enter |
|---|---|---|
| `none` | The author alone, and the private demo | Each person who can open the dashboard address. All actions belong to one user. |
| `oidc` | Company, with one or more OIDC providers | Each person that a provider permits and whose roles give access. See "Access to repositories". |

Private demo:

- The factory runs on a server.
- The dashboard listens only on the local address `127.0.0.1` of the server. It is not open to the internet.
- A person opens the dashboard through SSH port forwarding, for example `ssh -L 8080:127.0.0.1:8080 user@server`.
- SSH access to the server controls who can enter. The factory has no user list.
- The dashboard address setting is `http://localhost:8080`. The links in GitHub work for each person who has the SSH connection on the same port.
- The factory polls GitHub, so the server needs no open port for GitHub.

Caution: in the `none` mode, the factory does not know which person approved a spec.

Rejected: login with a GitHub account and an allowlist. It makes the factory manage access.

The `oidc` mode does not join the login account and the GitHub account by email. See "Access to repositories".

### Access to repositories

Decision: in the `oidc` mode, roles decide who can see and approve the tasks of a repository.

- `factory.yaml` lists the OIDC providers in `authProviders`: `id`, `name`, `issuer`, `clientId`, `clientSecretEnv`, and `rolesClaims`. The secret stays in the environment variable. A provider with no `rolesClaims` is refused, because nobody would get rights from it.
- A provider has `flow`: `code` (the default, set in `defaults.authProvider` of `factory.defaults.yaml`) or `id-token`. The code has no default value for it.
- The `id-token` flow is for a provider that the factory host cannot reach (for example, a Keycloak in a VPN). Only the browser connects to the provider. It uses the OIDC implicit flow: `response_type=id_token`, `response_mode=fragment`. A provider with this flow has `authorizationEndpoint` and `jwksFile`, and has no `clientSecretEnv`.
- The browser gets the ID token in the fragment. A static page on the callback route sends it to the factory with a same-origin `POST /api/auth/token/:id`. A fragment is never sent to a server, and a same-origin `POST` has the `SameSite=Lax` session cookie and passes the Origin check.
- The factory checks the token with `jose` and a local JWKS file: the signature, `iss`, `aud`, `azp` (when `aud` has many values), `exp`, `iat` (with 60 seconds of tolerance), `nonce`, and `state`. The factory reads the file at the start and never fetches keys. When the provider changes its keys, the operator updates the file and restarts the factory. A token with an unknown `kid` gets a message that tells this.
- The `id-token` flow has no `userinfo` request: the roles and the name must be in the ID token. The factory makes no HTTP request to the provider in this flow.
- A relative `jwksFile` is relative to the folder of the configuration file.
- No provider in the list is the `none` mode: one user with all rights, as before.
- The `none` mode needs a loopback host in `publicUrl`: `localhost`, a name that ends with `.localhost`, `127.0.0.0/8`, or `[::1]`. With another host, the configuration is not correct, and the factory does not start (`openAccessErrors()` in `apps/factory/src/config-rules.ts`). A save of the settings with this error is refused too. Date: 2026-11-25.
  - Reason: in the `none` mode each visitor is an admin, and the Origin check is off. The factory container has the Docker socket of the host, so an admin can get root on the host through a runner or an image.
  - The check uses `publicUrl`, not the listen address. In `compose.yaml` the factory listens on `0.0.0.0` in its container, and the port binding keeps it on `127.0.0.1` of the host.
  - A server with no login uses `publicUrl: http://localhost:<port>` and an SSH tunnel.
- The roles come from `rolesClaims` in the ID token and in the userinfo response. A string place is one top-level claim (it can contain dots). A list place is a path through nested objects, for example `[resource_access, ai-factory, roles]`.
- Each repository has `access.viewers` and `access.approvers`: role names. An approver is also a viewer. `admins` lists the roles with all rights on all repositories and on factory-wide actions.
- A user with no role has no rights.
- A user is the pair (provider `id`, `sub`). The factory does not join users by email.
- A task with no access gives `404`, not `403`: the answer does not show that the task exists.
- The browser keeps a session cookie, because `EventSource` cannot send a header.
- The session is an encrypted cookie (`@fastify/secure-session`). The key is `FACTORY_SESSION_KEY`: 64 hexadecimal characters (`openssl rand -hex 32`). It is required only when `authProviders` is not empty. The cookie needs no session table, and a restart does not log out the users. A session is valid for 12 hours. A session larger than 4000 bytes (a user with very many roles) fails at the login.
- The login is the OIDC authorization code flow with PKCE (`openid-client`). The factory reads the issuer configuration of each provider at the start, one try with no retry. A provider that fails stops the factory with an error that names the provider.
- In the `oidc` mode, each `/api/` route except `/api/health` and `/api/auth/*` needs a session (`401`). A `POST` or `DELETE` to `/api/` needs an `Origin` header equal to the origin of `publicUrl` (`403`). This protects against requests from other sites.
- The route `/api/me` tells the mode, the user, and the rights. `requestUser(req)` in `apps/factory/src/http/auth.ts` gives the user to the routes.
- Caution: a role name gives the same rights from each provider. Connect only the providers that the company controls.
- The code is `rolesFrom()` and `can()` in `apps/factory/src/http/access.ts`. They are pure functions.
- Audit of the person (`oidc` mode). A manual approval of a spec or a plan keeps the provider `id`, the `sub`, and the name of the person in the table `tasks` (`approved_spec_user_*`). A spec comment keeps the provider `id` and the `sub` in `author_provider` and `author_sub`, and the name in `author`. Only the name goes to the browser (`approvedSpec.userName`, `author`). The flag `mine` of a comment tells that the request user wrote it.
  - An automatic approval, an approval after the timeout, an approval with no user in the signal, and the `none` mode keep no user. The comment author in the `none` mode is `you`.
  - Delete of a spec comment: the author (same provider `id` and `sub`) or a user who can approve in the repository. Other users get `403`. The name is not used for this check.
  - Old comments and comments of the factory have no identity, so only an approver can delete them. The factory does not fill old rows.
- Each API route asks `can()` about the main repository of the task (`withTask(action, handler)` in `apps/factory/src/http/server.ts`). A task that the user cannot view gives `404`, the same reply as for a missing task. A viewer on an approver action gets `403`, before the state and body checks. Other repositories of a task add no check.
- The lists of tasks and repositories, the epic detail, and the story detail keep only the visible repositories. The flow report takes a list of repositories (`null`: all, for an admin and the `none` mode). `?repo=` with a hidden repository gives the same `400` as an unknown repository. The live log of a run needs the right to view its task. Only an admin can recheck the repositories.
- On `401`, the dashboard opens the login: directly the provider with one provider, `/login` with more. `returnTo` is the current path and query.
- The dashboard hides the buttons that `/api/me` does not permit. The backend still decides. The "Remove" button of a comment shows for an approver and when the flag `mine` of the comment is true.
- After the logout, the dashboard shows `/login?loggedOut=1` and does not redirect, so that the provider does not log the person in again at once. The logout does not end the session at the provider.
- A closed `EventSource` starts a check of `/api/me`, because `EventSource` does not give the status of the reply.

## Results of the final review

### Decisions

- Agent logs. The factory writes the events of each run to a file. The database keeps only the task state.
- Default pipeline. The factory contains a default pipeline. A repository with no `.ai-factory/` folder uses the default. The "Repositories" page shows a note, not an error. The demo needs this.
- Task states. One list of task states and status labels exists. The Temporal workflow owns the state. The database keeps a copy for the dashboard.
- Task state API. The factory has an HTTP interface that returns the state of a task. A status badge in GitHub can use it later.
- Failed code step. If the build or the tests fail at the limit, the factory adds a comment to the issue. It also adds the label `factory-failed`. It opens no PR.
- Issue changes during a task. Each run reads the current issue text and comments. The factory saves the text that each run used.
- Subscription token. The author created the token with `claude setup-token`. It is valid for 1 year. The value stays in an environment variable.
- Token test. On 2026-11-13, the author ran Claude Code with this token in a clean `node:22` container. The run returned the correct reply. The container had no other login.

Status badge:

- GitHub loads badge images through its own servers. They need a public address.
- For the demo, the author opens a public address with ngrok. Ngrok is a service that gives a public address to a local port.

Caution: the dashboard has no login in the `none` mode. Since 2026-11-25, the factory does not start in the `none` mode with an ngrok address in `publicUrl`. A demo with ngrok needs `authProviders`.

Decision:

- The factory has a second port that is read-only. It returns only the task state and the badge image.
- Ngrok opens only this second port. The dashboard stays on the local address.

### Secrets and tools in containers

Status: decision. Done on 2026-11-14. The section "Project secrets" has the details of the code.

Requirements from the author:

- Some projects need secret files in the container, for example `.edgerc` for Akamai.
- Some projects need a set of tools and a set of secrets.
- The factory needs templates for these sets.

Design:

- Two types of secrets exist. The GitHub token is necessary only for the push and the PR. Project secrets are necessary for the tools of the agent.
- GitHub token: the agent container gets no GitHub token. The runner pushes the branch and opens the PR after the run.
- Project secrets: `factory.yaml` defines each secret with a name and a source. The source is a local file or an environment variable. Secret values are not in the target repository and not in the database.
- Environment template: `factory.yaml` defines named templates. A template contains the container image with the tools, the secret files with their paths in the container, and the environment variables.
- Grant: `factory.yaml` gives each repository a template. The repository cannot get a secret that the factory owner did not give.
- Least access: each step in `pipeline.yaml` lists the secrets that it needs by name. The spec step gets no secrets.
- The factory copies the secret files to the container at the start. They go away with the container.
- The factory hides secret values in the logs before the dashboard shows them.

Example:

```yaml
secrets:
  akamai-edgerc:
    file: ~/.secrets/project-x/.edgerc
  registry-token:
    env: REGISTRY_TOKEN
environments:
  akamai-tools:
    image: factory/akamai-tools:1
    files:
      - secret: akamai-edgerc
        path: /home/agent/.edgerc
    env:
      REGISTRY_TOKEN: registry-token
repositories:
  - repo: org/project-x
    tokenEnv: PROJECT_X_GITHUB_TOKEN
    environment: akamai-tools
```

### Workflow engine

Decision: the factory uses Temporal from the first version. Temporal is a workflow engine that keeps the state of long processes. The 100-task target needs it, so the factory does not start with its own state code.

What Temporal does:

- One task is one workflow. The workflow stays alive during a review of many days.
- The approval, the "Request changes" action, and the three actions for a wrong spec are signals to the workflow.
- Each agent run is an activity. Temporal applies the retries and the time limits.
- After a restart, each workflow continues from its last step.
- The Temporal page shows the history of each workflow. It helps to find problems.

What stays in the factory:

- The factory database keeps the specs, the comments, the checkpoints, and a copy of the task state for the dashboard.
- Activities write the task state to the database. The dashboard reads the database, not Temporal.
- At the start, the factory removes containers that have no active run.

Infrastructure:

- Local machine and server: Temporal runs in containers with PostgreSQL. Docker Compose starts them. The author changed this decision on 2026-11-13. The first plan was `temporal server start-dev` on the local machine.

Programming model:

- Workflow code only decides the order of the steps. It cannot read files, call the network, or read the clock directly.
- All work with the outside world is in activities.
- The reason: after a restart, Temporal runs the workflow code again from the saved history. The code must give the same decisions each time.
- A change to the workflow code needs care if old workflows still run. Temporal has a version function for this.

### Risk

- Size. The path to the first full demo is stages 1 to 3. Stage 4 is not necessary for the demo.

## Stage 1 decisions

Date: 2026-11-13. Status: decision. The author approved these decisions before the start of stage 1.

### Code step with review and QA

The author added two agents after the code step. QA means quality assurance.

```mermaid
flowchart LR
  spec --> code["code and tests"]
  code --> review
  code --> qa
  review --> gate{"blocking findings?"}
  qa --> gate
  gate -- "yes, round < limit" --> code
  gate -- no --> pr["PR"]
  gate -- "yes, limit" --> draft["draft PR with open findings"]
```

- The code agent writes the code and the tests. It runs the tests.
- The review agent starts in a new container with no context from the code agent. Its input is the issue, the spec, and the diff of the branch. Its output is a list of findings. Each finding has a file, a line, and a severity.
- The QA agent compares the requirements of the spec and the issue with the tests. Its output is a list of cases that have no test. The QA agent does not write code. The code agent adds the missing tests.
- The review agent and the QA agent run at the same time on the same commit.
- Only findings with the severity `blocking` send the task back to the code agent. The factory sends the findings of the two agents in one fix round.
- Other findings go to the "Review notes" section of the PR.
- The setting `maxFixRounds` limits the fix rounds. The default value is 3.
- At the limit, the factory does not stop the task. It opens a draft PR. The PR has an "Open findings" section. A person decides.
- The role and the agent are settings of a pipeline step. For example, the review step can use a different agent.

### Local environment

- Docker Compose starts the long-lived services: PostgreSQL, the Temporal server, the Temporal UI, and the factory.
- One PostgreSQL server keeps three databases: `factory`, `temporal`, and `temporal_visibility`.
- All published ports use the address `127.0.0.1`. The factory listens on `0.0.0.0` inside its container. The port binding keeps the dashboard on the local address of the host.
- The Temporal UI uses the port 8233. The dashboard uses the port 8080.
- The factory does not keep a copy of the token values. Docker Compose passes the token variables from the shell to the factory. The file `compose.yaml` contains only the names of the variables.
- `compose.yaml` passes only the variables that each installation can use: `FACTORY_SESSION_KEY`, the App `personal` of the README, the agent credentials, and the `AZURE_*` variables. The `tokenEnv` variables, the variables of other Apps, and the project secrets with the source `env` are in `compose.override.yaml`. Git ignores this file, and Docker Compose merges it over `compose.yaml`. `compose.override.example.yaml` is the template. The skills `repo-token` and `github-app` add their lines to `compose.override.yaml` and make it if it does not exist. Date: 2026-11-25. Reason: the repository becomes public, and the names of the variables told the repositories of the author.
- The author sets the tokens with mise in a local file. Git ignores this file.
- The factory starts one container for each agent run. This rule stays. Agents are not long-lived Compose services.
- In stage 1 the simulated agent runs in the factory process. The Docker runner comes in stage 2. In stage 2, the factory uses the Docker socket of the host.

Caution: access to the Docker socket gives root access to the host. Keep the dashboard on the local address.

- The file `factory.yaml` contains the email of the Git author. Git ignores this file. The repository contains `apps/factory/factory.defaults.yaml` with the default values and the examples. See "Configuration defaults and layers".

### Task states and status labels

The Temporal workflow owns the state. The database keeps a copy for the dashboard.

| State | Label | Meaning |
|---|---|---|
| `queued` | `factory-working` | The task waits for a runner. |
| `spec_running` | `factory-working` | The agent writes the spec. |
| `spec_review` | `factory-needs-you` | The spec waits for a person. |
| `coding` | `factory-working` | The agent writes the code and the tests. |
| `reviewing` | `factory-working` | The review agent and the QA agent check the code. |
| `needs_spec_change` | `factory-needs-you` | The agent found a blocking problem in the spec. |
| `pr_ready` | `factory-pr-ready` | The PR is open. The task waits for the merge, the close, or a "Request changes" review. |
| `pr_closed` | `factory-done` | The PR is closed with no merge. The task waits `prClosedDays` for a reopen. |
| `merged` | `factory-done` | The PR is merged. This state is final. |
| `stopped` | `factory-needs-you` | A person stopped the task. |
| `failed` | `factory-failed` | A step failed. |
| `cancelled` | `factory-done` | The task is cancelled. This state is final. |

In stage 1, the factory does not set labels in GitHub. The spec step approves the spec automatically, because the spec review comes in stage 3.

### Five status labels

Date: 2026-11-17.

A status label shows what a person must do, not the step of the task. The factory keeps the 12 states. It shows 5 labels on GitHub:

| Label | Color | States |
|---|---|---|
| `factory-working` | `c5def5` | `queued`, `spec_running`, `coding`, `reviewing` |
| `factory-needs-you` | `fbca04` | `spec_review`, `needs_spec_change`, `stopped` |
| `factory-failed` | `d73a4a` | `failed` |
| `factory-pr-ready` | `0e8a16` | `pr_ready` |
| `factory-done` | `6f42c1` | `merged`, `pr_closed`, `cancelled` |

- A change between two states with the same label sends no request to GitHub. Fast steps add no events to the issue timeline. The dashboard and the status comment show the step.
- The factory removes only the current status labels. The repository owner removes the old labels by hand.
- The factory does not delete the old labels from the repositories. It sets the color of a label only when it creates the label.

### Stop and retry

- The "Stop" button cancels the current run. The task goes to the state `stopped`. The workflow stays alive.
- The "Retry" button starts the failed or stopped step again from the last checkpoint. It works in the states `stopped` and `failed`.
- The dashboard has no "Cancel" button in stage 1.
- A "Stop" or "Cancel" at any time stops the task before the next agent step starts, also during the save of the state. The workflow checks the flags again after the state save and before it starts the agent. The "Cancel" section uses the same rule.

### Restart of the factory

- Completed steps do not run again.
- If the factory stops during a run, Temporal starts the step again as a new run. The old run gets the state `interrupted`. Its log file stays.
- A new run uses the last checkpoint. This is the same rule as for a retry.
- The worker sends a heartbeat every 2 seconds. "Stop" and a lost worker show with the next heartbeat. The default interval of the SDK was 12 seconds.
- Known limit: the factory does not add the cost of an interrupted run to the task. The log file keeps the last usage event of the run.

### Tasks and issues

- The factory creates one task for each issue. It checks the database, not only the workflow ID. The reason: Temporal removes closed workflows after the retention period.
- The poller is a timer in the factory process. It is not a workflow.
- If a person removes the label during a task, the factory does not stop the task in stage 1. The dashboard shows a "label removed" mark. The final behavior is an open question.
- The factory updates the "label removed" mark only for tasks in these states: `queued`, `spec_running`, `spec_review`, `coding`, `reviewing`, `needs_spec_change`, `stopped`, and `failed`. The reason: a merged PR closes the issue, and the poller reads only open issues, so the factory cannot tell a removed label from a closed issue. After the PR is ready, the mark keeps its last value. Migration `0013` cleared the wrong mark of the finished tasks.

### Run events

- Each event is one JSON line in the file `<dataDir>/runs/<taskId>/<runId>.jsonl`.
- Each event has the fields `v`, `seq`, `ts`, `taskId`, `runId`, `source`, and `type`.
- The source is `factory`, `runner`, or `agent`.
- The types are `run.started`, `log`, `message`, `tool.call`, `tool.result`, `usage`, `artifact`, `finding`, and `run.finished`.
- The factory sets `seq` and `ts`. It replaces token values with `***` before it writes an event.
- The dashboard receives the live log through Server-Sent Events (SSE). After a lost connection, the dashboard sends the last `seq`. The server continues from that event.
- The board receives changes through SSE. PostgreSQL `LISTEN` and `NOTIFY` send the changes to the server.
- The board listener reconnects until it succeeds. The wait starts at 1 s, doubles after each failure, and stops at 30 s. The listener ends each broken client. After a reconnect, it sends one `tasks`, `runners`, and `repositories` message, so the dashboard reads the lists again. A failure of the first connection still stops the factory start. `stop()` cancels the pending reconnect.
- The live log route stops its timer and does no read after the client disconnects.

### Agent and Runner interfaces

- `Runner` starts a workspace, copies files in, runs a command, copies files out, and removes the workspace. It has no shared folders.
- `Runner` has a host setting. It also lists orphan workspaces, and the factory removes them at the start.
- `Agent` receives the input files, the last checkpoint, the findings of the last round, and the limits. It returns an outcome, a new checkpoint, output files, findings, and the usage.
- An agent failure is a result, not an exception. Temporal repeats an activity only after an infrastructure error.

### Simulation stays in the simulated classes

- `SimulatedRunner` gets a responder in its constructor: a function that makes the output of a command from the command, the files of the workspace, and the environment. `defaultResponder` handles the check command, `sim-exec`, and all other commands. `Runner`, `ExecOptions`, and the check code carry no simulation data.
- `SimulatedAgent` gives the output of a command in a file `sim/exec/<n>.json` that it copies in, and runs `['sim-exec', path]`. It writes its result files with `copyIn`. `SimulatedRunner` has no `writeFile` and no `readFile`.
- `Agent.needsRepository` is replaced by three fields: `requiredRunnerType` (`'docker'` or `null`), `usesRepository` (repository bundle and the commit of the spec), and `usesWorkspaceInputs` (project secrets and the `prepare` script). Code uses `agentTraits(agent)`.
- `agentTraits` falls back to the old `needsRepository`, because a person must still change the agents of `.ai-factory/gates/harness.ts`. After that change, a later task removes the fallback.
- `SIMULATED_SHA` is the stored commit ID of a spec approval with no repository. Its value is `simulated`.

### Simulation triggers

The simulated agent, check, and PR review read one script from the issue text. Only `apps/factory/src/agent/sim-script.ts` parses it. The script helps to test the dashboard.

- Format: one fenced block with the language `sim`. Each line is `key: result` or `key: [result, ...]`. `#` starts a comment. The parser is a small line reader, not a YAML library, so an error shows the line of the block. An unknown key or result, an empty list, a duplicate key, a line with no `:`, and a second block are errors.
- The last item applies again: when the index is past the end of the list, the last result is used. A key with no line gives its default.
- Index: `plan`, `spec`, and `code` use the attempt of the step − 1. `review`, `qa`, and `check` use the round. `pr` uses 0.
- Keys: `plan` (`task`, `epic`, `bigplan`), `spec` (`ok`, `questions`, `mermaid`, `fail`), `code` (`ok`, `fail`, `blocked`), `review` and `qa` (`approve`, alias `ok`, and `changes`), `check` (`ok`, `fail`), `pr` (`none`, `prreview`, `prspec`, `prreply`).
- The old markers (`\bsim:[a-z]+\b`) are short forms of lines. The table is in `README.md`. An unknown marker is ignored. Two markers for the same key join: the items of each marker, then the last item of the last marker. `sim:blocked sim:fail` is `code: [blocked, fail, ok]`. A key of the block replaces the markers for the same key.
- A bad script fails the agent step with the parser error. The check and the PR review use the defaults, so they do not throw.
- The simulated epic plan writes the script of the epic, with no `plan` line, as a `sim` block in each story body.

## Stage 2 decisions

Date: 2026-11-13. Status: decision. The author approved the plan of stage 2. The code follows these rules.

### Repository transfer

The agent container gets no GitHub token. The factory moves the code with `git bundle`.

```mermaid
sequenceDiagram
    participant G as GitHub
    participant F as Factory (mirror)
    participant C as Agent container
    F->>G: fetch the default branch (token)
    F->>C: copy repo.bundle (default branch, task branch)
    C->>C: agent commits on factory/<issue>
    C-->>F: copy branch.bundle (only the new commits)
    F->>F: import the commits to the mirror
    F->>G: push factory/<issue>, open the PR (token)
```

- The factory keeps a bare Git mirror of each target repository in `<dataDir>/repos/`. The mirror is in the factory data volume. It is not shared with a container.
- The token goes to Git as an HTTP header in an environment variable. It is not in the arguments, the remote address, or a file.
- The task branch is `factory/<issue number>`. It stays in the mirror until the PR step. The next runs of the task get it in the bundle.
- If the agent leaves changes that it did not commit, the factory script commits them with a clear message. The work does not go away.
- Commits and PRs have no co-author line and no other attribution. The factory starts Claude Code with empty `attribution` settings. The finish script removes a `Co-Authored-By` line from the new commits if one is there. It does not change the commits of the base branch that a merge brings into the task branch: a GitHub squash merge has a `Co-authored-by` line, and a rewrite gives copies with new SHAs, so the PR still conflicts with the base branch.
- A `code` run succeeds if this run made new commits, or if the task branch of a repository had commits before the run. A fix round with no new commits is not a failure when the branch already has work. The code names this check `branchHasCommits`. Date: 2026-11-16. Issue: #40.
  - A stricter rule (only new commits count) is possible. It is not selected now, because the refactor of #40 must not change the behavior.
- The factory owns the task branch `factory/<issue number>` and pushes it with `--force`. Date: 2026-11-16. Issue: #14.
  - A person must not push to this branch. Since 2026-11-17 the factory stops before it removes the commits of a person. See "Push of the task branch" in "PR rounds".
  - Reason: the mirror is the source of the branch. The factory does not fetch the task branch back from GitHub.
  - A person who wants a change writes a spec comment or an instruction in the dashboard, or a "Request changes" review on the PR. After the merge or close of the PR, the person can make their own branch.

### Docker runner

- The runner uses the `docker` command. For the host `ssh://user@host`, only `DOCKER_HOST` changes.
- The container starts with `sleep infinity`. Each command of a run is a `docker exec`.
- Files go in and out as tar streams through `docker cp`. The folder `/work/in` has the input, `/work/repo` has the repository, and `/work/out` has the result.
- Each container has the label `ai-factory.run`. At the start, the factory removes each container with this label.
- "Stop" and the limits stop the container with `docker kill`. Killing the docker client does not stop the process in the container.
- The factory container uses the Docker socket of the host. The factory image contains `git` and the `docker` command.

### Agent images

- The names in `factory.yaml` are `ghcr.io/akuchin/ai-factory/<image>:1`, for example `ghcr.io/akuchin/ai-factory/agent-node:1`. Below, the short names are `agent-<name>:1`.
- `agent-base:1` contains Node.js, Git, Claude Code, and Copilot CLI with fixed versions. `COPILOT_AUTO_UPDATE=false` stops the self-update of Copilot CLI. The user `agent` (uid 1000) runs the agent, because Claude Code refuses to skip the permission checks for root.
- Project images start from the base image. `agent-rust-tauri:1` adds Rust, pnpm, and the Tauri libraries for `akuchin/kknow`.
- `agent-akamai:1` is one image for all Akamai repositories of `your-org`: the wrapper `edge-tools`, `edge-terraform`, `edge-workers`, and `edge-sandboxes`. Date: 2026-11-13.
  - Tools with fixed versions: uv, Python 3.12, Terraform, shellcheck, netcat, lsof, Java 17, and the Akamai CLI. `sbx` needs `lsof` to find the sandbox client (added on 2026-11-14). The versions are the same as in the `mise.toml` files of these repositories. The Terraform archive and the Akamai CLI binary have a SHA-256 check.
  - The build adds the Akamai CLI packages (`sandbox`, `property-manager`, `edgeworkers`, `dns`) and the Sandbox Client. They come from public repositories of Akamai.
  - The Sandbox Client has a fixed version and a SHA-256 check. The build downloads the release ZIP and does not run `akamai sandbox install`. Reason: that command asks the GitHub API with no token, and in GitHub Actions it gets 403 (rate limit). Date: 2026-11-18.
  - The image contains only public tools. It contains no code of the private repositories, and the build needs no GitHub token. Reason: the author does not want private code in an image.
  - `sbx`, the skill `akamai-sandbox`, and the other checkouts come from the factory at the start of a run, as the task repository does. See "Tasks in more than one repository". The factory has the token. The agent container gets no token.
  - The image contains no Akamai secrets. `~/.edgerc` comes with the project secrets. `sbx` gets the API token from the API login of the Akamai dashboard (2026-11-14).
- `agent-node:1` adds pnpm and shellcheck to the base image. It is for `akuchin/ai-factory`: the factory develops itself. Date: 2026-11-15.
  - The template `node-pnpm` uses the volume `factory-cache-node` on `/cache`. The pnpm store is in this folder.
  - Reason: the factory needs only Node.js and pnpm. The image `agent-rust-tauri:1` is large and has Rust, Tauri, and Chromium.
  - The agent container gets no Docker socket. The Docker test skips, because the image `agent-base:1` is not in the container.
  - shellcheck is for the test of the container scripts (see "Container scripts are files"). Build the image again (`pnpm images`) to get it.
  - `.ai-factory/pipeline.yaml` of the factory: `prepare` runs `pnpm install --frozen-lockfile`, and `check` runs `.ai-factory/check.sh`. See "Dogfooding".
- `agent-java25-gradle:1` is for Java projects with Gradle, for example `your-org/catalog-api` (Micronaut, Log4j 2, the MongoDB driver, Lombok). Date: 2026-11-16.
  - Tools with fixed versions: Azul Zulu JDK 25.0.5 and `mongod` 8.0.38. The archives have a SHA-256 check. Reason: the project team uses Azul Zulu. MongoDB has no Debian 12 build for arm64, so the image uses the Ubuntu 22.04 build. It works on Debian 12.
  - Gradle is not in the image. The project uses its Gradle wrapper. The libraries are Gradle dependencies, not image tools.
  - The template `java25-gradle` uses the volume `factory-cache-gradle` on `/cache`. `GRADLE_USER_HOME` is `/cache/gradle`: the wrapper, the dependencies, and the build cache stay in the volume.
  - The factory does not make a native image, so the image has no GraalVM. CI makes the native image. Reason from the author: a native build is slow and needs 4 to 8 GB of memory.
  - The tests start MongoDB with Testcontainers, as in CI. The template `java25-gradle` sets `docker: true`. See "Docker in a run". Changed on 2026-11-16: first the image set `MONGODB_URI` for a local `mongod`. Then the tests in CI had no MongoDB, because the team uses Testcontainers there. `mongod` stays in the image for the old prepare scripts.
- `pnpm images` (`infra/images/build.sh`) builds the images on this machine, with the names of the registry. `pnpm images agent-node` builds only one image. The list of images is the folders `infra/images/agent-*`.

### Agent images in the registry

Date: 2026-11-18.

- The workflow `.github/workflows/images.yml` builds the agent images and pushes them to GitHub Container Registry: `ghcr.io/akuchin/ai-factory/<image>:1` and `:sha-<commit>`.
- It runs only on a push to `master` that changes `infra/images/`, `packages/mermaid-check/check.mjs`, or the workflow file. A person can also start it by hand (`workflow_dispatch`).
- It builds only the changed images. It compares the push with the previous commit of the push (`github.event.before`).
  - A change of `agent-base`, of `mermaid-check`, or of the workflow builds all images, because the project images start from the base image.
  - A change of only a project image builds only that image. It uses the base image from the registry (`BASE` build argument).
  - With no previous commit (a hand start, a new branch, a force push), the workflow builds all images.
- The images are for `linux/amd64` and `linux/arm64`. arm64 builds in QEMU. The images compile nothing, so the emulation is slow but acceptable. Reason: a Mac with Apple silicon and an x86_64 server use the same names.
- The packages are private. Date: 2026-11-25. Before, they were public.
  - Reason: the images contain Claude Code and Copilot CLI. Their licenses give no permission to share copies of them. The repository becomes public, and a public image would share these copies with each person.
  - GitHub makes a new package private. A package that was public stays public: a person sets it to private once (**Package settings** > **Change visibility**).
  - The workflows push to `ghcr.io/${{ github.repository }}`. A fork pushes to its own registry. `pnpm images` uses `FACTORY_IMAGE_REGISTRY` for the names.
- The docker client of the factory container pulls the images, also for an `ssh://` runner. It reads the login from `DOCKER_CONFIG=/docker`. `compose.yaml` mounts `FACTORY_DOCKER_DIR` (default `~/.ai-factory/docker`) read-only on `/docker`. The login is a classic token with only `read:packages`, because GHCR does not accept a fine-grained token. The README tells how to write `config.json` with the `docker:cli` container, which has no credential helper.
- `factory.yaml` uses the names of the registry. Reason: the namespace belongs to the author. With names that have no registry (`factory/agent-node:1`), Docker pulls a missing image from Docker Hub, and anyone can own the name `factory` there. That image would get the tokens of the run.
- The setting `pull` of a Docker runner goes to `docker run --pull`:
  - `missing` (default): Docker pulls an image only if the host does not have it.
  - `always`: Docker asks the registry at each start and pulls only the changed layers. A new image with the same tag reaches the next run. Use it on a remote host.
  - `never`: only the local images. Use it when you change a Dockerfile and test the image of `pnpm images`.
- A remote runner host needs only Docker and the SSH access. The factory does not copy images to the host.

### Move of the data to another host

Date: 2026-11-18.

- `pnpm data:export <file>` and `pnpm data:import <file>` (`infra/migrate_data.sh`) move the databases and the volume `factory-data`. The file is a tar with `postgres.sql.gz` (from `pg_dumpall --clean --if-exists`) and `factory-data.tgz`.
- A dump and not a copy of the volume files. Reason: the old host is a Mac with arm64 and the new host is x86_64. PostgreSQL does not guarantee that its data files work on a different architecture.
- The volume `factory-data` moves too. It has the run logs and the Git mirrors. With `github.write: false`, the task branches are only in the mirrors.
- The export stops the factory, Temporal, and the Temporal UI, and does not start them again. Reason: two factories with the same data start the same tasks two times.
- The import stops if the database `factory` has tables or the volume `factory-data` has files. It does not overwrite data.
- The Temporal workflows are in the same databases. A task that waits for a review continues on the new host.

### Environment templates

- The section `environments` in `factory.yaml` defines the image and the named volumes of each template. A repository selects a template with `environment`.
- The volumes keep the build caches on the runner host, for example the Cargo registry, the Cargo target folder, and the pnpm store. They are not factory folders, so the copy rule stays.
- All containers of a template share its volumes. Cargo locks its target folder, so two parallel builds wait for each other.
- The templates also grant the project secrets. See the section "Project secrets".
- The template `akamai-tools` uses the volume `factory-cache-akamai` on `/cache`. The image sets the caches of uv, Terraform plugins, and npm in this folder.

### Token of a repository

Date: 2026-11-16.

- The skill `repo-token` (`.agents/skills/repo-token/`) makes the fine-grained token of a repository with fewer manual steps.
- GitHub has no API that makes a fine-grained token. The skill opens the token form with values from the URL: the name, the description, the owner, the expiry, and Contents, Pull requests, and Issues with write access.
- The URL cannot select the repository. The person selects it, clicks **Generate token**, and copies the token.
- The script takes the token from the clipboard. It checks access to the repository and to no other repository. It writes the token in `mise.local.toml`, adds the variable to `compose.override.yaml`, checks `tokenEnv` in `factory.yaml`, and clears the clipboard. It never prints the token.

### Docker in a run

Date: 2026-11-16.

- An environment template can set `docker: true`. Then each run gets its own Docker daemon. The default is `false`.
- The Docker runner makes a network for the run and starts a `docker:29.9.2-dind` container in it with the network alias `docker`. The workspace joins the network and gets `DOCKER_HOST=tcp://docker:2375` and `TESTCONTAINERS_HOST_OVERRIDE=docker`.
- The daemon has no TLS. Only the containers of the network of the run can connect to it.
- The check of the project runs in the workspace, so it also has the daemon.
- `remove` deletes the workspace, the sidecar with its volume (the images that the tests pulled), and the network. `listOrphans` also finds a network with no container.
- The workspace never gets the Docker socket of the host.
- Reason: teams test with Testcontainers in CI. With no Docker, the agent cannot run the same tests, and a factory-only test setup breaks CI.
- Caution: the sidecar is privileged. The agent controls its daemon and can start a privileged container in it. Such a container can get to the host kernel and devices. On Docker Desktop, the host is the Linux VM that also runs the factory. This is much harder than with the host socket, but it is not full isolation. Set `docker: true` only for repositories with trusted issue authors.
- Each run pulls its images again, because the sidecar volume goes away with the run. A shared image cache is possible later.
- `pnpm images` also pulls the `docker:dind` image.

### Git author of a repository

Date: 2026-11-13.

- A repository in `factory.yaml` can set its own `gitAuthor`. The factory uses it for the spec commit and for the commits of the agent in this repository.
- If the repository has no `gitAuthor`, the factory uses `gitAuthor` from the top level.
- Reason: a corporate repository needs the corporate email of the author. A personal repository keeps the personal email.

### Tasks in more than one repository

Date: 2026-11-13.

The Akamai workspace has a wrapper repository and three project repositories. A task can change one or more of them, for example a property and an EdgeWorker. The tool `sbx` also can have bugs.

- A repository in `factory.yaml` can list more repositories in `with`. The main repository has the issues, the label, `.ai-factory/`, and the spec.
- All repositories of a task can change. A list "only for reading" is not necessary.
- Each repository in `with` is a checkout in `/work/repo/<path>`. This is the layout of `install.sh` of the Akamai wrapper, so `sbx` finds the other checkouts with no settings.
- The factory writes `/<path>/` in `.git/info/exclude` of the main checkout. The main repository never takes the files of a checkout.
- The task branch has the same name in all repositories: `factory/<issue>`.
- The factory keeps a mirror of each repository. The container gets a bundle of each repository and no token. After a code run, the factory takes a bundle from each repository with new commits.
- The protected folders `.ai-factory/` and `.github/workflows/` apply in each repository.
- The PR step opens a PR in each repository with new commits. The PR of the main repository closes the issue and lists the other PRs. The other PRs say "Part of <main>#<issue>".
- The main repository gets a PR only when its task branch has new commits, the same as a `with` repository. With `commitSpec: false`, a task can change only a `with` repository. A PR with no commits fails at GitHub with "No commits between ...".
- The lead PR of a task is the PR that closes the issue and that the factory follows. It is the main PR when there is one. Else it is the first `with` PR with new commits (order of `repo.with`). Each PR step selects it again.
- `tasks.pr_repo` holds the repository of the lead PR. `null` means `task.repo`. The poller, the PR rounds, the review replies, the conflict round, the story merge, and the end check use this repository with `tasks.pr_number`. A task that started before this change has `null` and works as before.
- A lead PR in a `with` repository closes the issue with `Closes <owner/repo>#<issue>.` (Jira: the usual `Issue:` line). The factory opens the other `with` PRs before it, so its body lists them. If a later round adds commits to the main repository, the main PR becomes the lead PR.
- The database keeps the branch and the PR of each `with` repository in `task_repos`. The task page shows them.
- The board shows all PRs of a task: the PR of the main repository and the PRs of the `with` repositories. When a task has more than one PR, each link has the repository name, for example `edge-terraform#587`.
- A repository can be in one place only. Two places give two tasks with the same branch name in one mirror.
- The "Repositories" page has one more check: the tokens have access to the `with` repositories.
- With `github.write: true`, the checks of the main repository and of the `with` repositories also read the PR list. A token without the permission "Pull requests" fails the check. The check cannot test the write without a write, so it reads only.

- Selection of the `with` repositories (2026-11-28). The pipeline setting `withSelection` has the values `all` (default) and `spec`. With `spec`, the spec and plan agents get all `with` repositories and write `out/repos.json`, a JSON array of `path` values. The factory checks the names and stores the list in `spec_versions.repos`. A person can change the list with checkboxes at the approval. `commitSpec` stores the approved list in `tasks.with_repos`: the list of the person, else the list of the agent, else (for a story) `repos` of the story in the plan. `null` means all repositories. Reason: a run with all checkouts copies large bundles to the runners, and the code, review, and QA agents read code that the task does not touch.
- `prepareRepository()` is the only place that applies the selection. A run that does not write a spec gets: the approved list, the repositories with `always: true`, and the repositories that have the task branch in the mirror. `inputBundle()`, `collectBundles()`, `setup.sh`, and `finish.sh` do not change. The spec and plan runs always get all repositories. A task that started before this setting keeps all repositories. Reason: one place is easy to test, and a repository with commits of the task must stay in each run, or its commits are lost at the PR step.
- `with[].description` and `with[].always` are optional keys in `factory.yaml`. With no `description`, the spec run takes the GitHub description of the repository (a cache of 10 minutes in the process). An error of GitHub gives no description and a `warn` line. Reason: the spec agent needs to know what a repository is for. `always: true` is for a repository that `prepare` or a tool needs in each run.
- The `prepare` and `check` scripts get `FACTORY_WITH`: the `path` values of the `with` checkouts of the run, separated by a space. Reason: a script cannot expect all checkouts any more.
- The dashboard task DTO has `withChoices` (a repository, a path, `always`, and `hasBranch`), `withSelection`, and `selectedRepos`. `withRepos` stays the list of the repositories that have the task branch. The route of the approval refuses a path that is not in `with` of the task (400). The signal `approveSpec` carries `repos`, and the workflow passes it to `commitSpec` behind the patch `with-selection`.
- `commitSpec` stores the selection only with `withSelection: spec`. With `all`, the column stays `null`, and the activity makes no store call.
- A missing repository: `needs_repos` (2026-11-28). With `withSelection: spec`, an agent of the role `code`, `review`, `qa`, or `triage` can end a run with the outcome `needs_repos` and write the `path` values to `out/repos.json`. The prompt tells about this only when at least one `with` repository is not in the run (`RepositoryInput.missingWith`).
- The activity `runAgentStep` checks the request (`checkNeededRepos()`), because it knows the stored pipeline and the checkouts of the run. A wrong request gives a `failed` run with a clear error. A correct request gives the step result `needs_repos` with `neededRepos`.
- `phase()` is the only place that restarts a step, behind the patch `needs-repos`. It adds the paths with the activity `addTaskWithRepos` (the union, in the stored order) and runs again only the step that asked. The other results of the phase are kept. The round counters do not change, and the task state does not go to `failed`, so the flow report counts no rework.
- Each step restarts one time for each pass of the phase. A second request fails the task, and a retry by a person gives one restart again. Reason: a loop of requests must end, and a person can decide after a failure.
- A `needs_repos` run keeps no commits and no notes, as a `failed` run. The restarted run starts from the same branch. Reason: the agent must ask before it changes code. The run state is `failed`, and the run row has `needed_repos`.
- When another step of the phase fails at the same time, the phase fails as before, and the factory still adds the repositories, so that a retry gets them. The added repositories stay in the task.

### Shallow history in the container
- Shallow history (2026-11-29). The pipeline setting `history` has the values `full` (default) and `shallow`. With `shallow`, each repository of a run gets only the commits from the root up to the ref tips. The factory mirror keeps the full history. A stored pipeline with no `history` acts as `full`.
- The root is `git merge-base --octopus` of the base, the task branch (if it exists), the default branch of a story, and, for a spec or plan run, the last spec base (if it is in the mirror). All refs meet in the root, so a merge, `git diff origin/<base>...HEAD`, and the return of new commits work. `finish.sh`, `importBranch()`, and the PR step do not change.
- The delivery is a shallow bare repository: `git init --bare` and `git fetch --depth <count of root..ref + 1> file://<mirror>` for each ref, with the mirror ref names. `pack-refs --all` and `packTar()` make `in/repo.git.tar`. `setup.sh` unpacks it to a temporary folder and fetches the same refs with `--update-shallow`. Reason: Git cannot pack a shallow history in a bundle, and the `file://` URL is necessary because Git ignores `--depth` for a plain path.
- When there is no common root, or no ref gets a smaller history, the run gets the full bundle and the log line `Full history: <reason>.`. The prompt tells the agent about the shallow history only when a checkout is shallow.
- Risk: a build that reads old history or tags (for example `git describe`) can fail. The container gets no tags in both modes.

### Preparation of the workspace

Date: 2026-11-13.

- `pipeline.yaml` can set `prepare`: a script or one command. The factory runs it in each run, after the repositories are ready and before the agent starts.
- Reason: the agent decided itself how to install the dependencies, so two runs could have different workspaces. The script makes the workspace the same in each run.
- The preparation runs in all steps. Review and QA can run the tests, so they need the same workspace. The script can read `FACTORY_STEP` to skip work.
- The factory uses its copy of the script from the default branch, as for the check. A PR cannot change the commands.
- The preparation gets no GitHub token and no model token. It gets the project secrets of the step: a project can need them, for example to remove the old resources of its tools. The author changed this rule on 2026-11-14. It must not change a file that Git tracks. The new files that Git does not ignore go to `.git/info/exclude`.
- A failed preparation fails the run. It is not an infrastructure error, so Temporal does not repeat it. A person uses **Retry**.
- The time of the preparation is a part of the time limit of the step. The workflow did not change.

### Claude Code agent

- The command is `claude -p --output-format stream-json --verbose --dangerously-skip-permissions --max-budget-usd <step limit>`. The prompt goes through stdin.
- The setting `claude.credentialEnv` lists the names of the credential variables. Only the `claude` command gets the values, not the container start.
- The `claude` command gets only the first variable of `claude.credentialEnv` that is set, with its own name. Reason: when Claude Code gets two credentials, it selects one by its own rules, and it can charge the API key and not the subscription.
- The reserved variable names and the secret names come from one list: `AGENT_CREDENTIAL_VARS` in `apps/factory/src/agent/credentials.ts`. An environment must not set these variables, and the redactor hides their values.
- The default prompts of the four roles are in `apps/factory/prompts/`. A project changes them in `.ai-factory/pipeline.yaml`. See "Prompt templates".
- The agent writes its result to `/work/out`: `result.json` (outcome and summary), `notes.md` (the checkpoint), `spec.md`, `findings.json`, and `problem.md`.
- The review agent and the QA agent return no checkpoint. Only the spec step and the code step change the notes.
- Claude Code gives the exact cost only at the end of a run. During the run, the factory estimates the cost from the tokens and the model price. The price table is in `apps/factory/src/agent/prices.ts`. The exact cost replaces the estimate at the end.
- The estimate is usually too low: Claude Code reports the output tokens of a message before the message ends. Claude Code applies the cost limit itself with `--max-budget-usd`. The factory also stops a run when the estimate goes above the limit.

### Copilot CLI agent

Decided on 2026-11-16. The author tested Copilot CLI 1.0.112 in `factory/agent-base:1` before the change.

- The agent ID is `copilot-cli`. `agent: copilot-cli` in `factory.yaml` or in a step of `pipeline.yaml` selects it.
- A repository in `factory.yaml` can set its own `agent` (2026-11-16). The order is: `agent` of the step in `pipeline.yaml`, then `agent` of the repository, then `agent` of the factory. Reason: the agent is a setting of the factory, not of the project. A change of the agent of one repository needs no commit in that repository. The first repository with Copilot CLI is `your-org/edge-tools`.
- The command is `copilot --output-format json --yolo --no-ask-user --no-auto-update --disable-builtin-mcps --disable-client-telemetry --secret-env-vars COPILOT_GITHUB_TOKEN --max-ai-credits <limit> --usage-output-file /work/copilot-usage.json --model <model>`. The prompt goes through stdin.
- The token is a fine-grained personal access token with only the account permission "Copilot Requests". It has no access to the code of the repositories. The rule "the agent container gets no GitHub token" stays correct for the repositories.
- Copilot CLI reads the token only from `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN`. The setting `copilot.credentialEnv` gives the names of the variables of the factory. The factory gives the value of the first variable that is set to the `copilot` command as `COPILOT_GITHUB_TOKEN`.
- `--secret-env-vars` removes the token from the shell commands of the agent. The test on 2026-11-16 showed an empty value in the shell of the agent.
- `--disable-builtin-mcps` removes the GitHub MCP server. Without it, the agent can use GitHub with the token.
- Copilot CLI has no model aliases and no Fable model. The defaults of `copilot.models` are `claude-opus-5.5` for `x-strong` and `strong`, `claude-sonnet-5.5` for `base`, and `claude-haiku-5.5` for `light`. The account and its organization decide which models are available.
- The cost unit is the AI credit. One AI credit is 0.01 USD. The factory gives `maxCostUsd / 0.01` as `--max-ai-credits`. Copilot CLI refuses a limit below 30 AI credits, so a step limit below 0.30 USD becomes 0.30 USD. The limit is soft: one model call can go above it.
- During the run, the cost comes from the `session.usage_checkpoint` lines of the output. The output has no token counts. At the end, the factory reads `/work/copilot-usage.json`: the exact cost and the tokens of each model. The file is not in `/work/out`, because the agent does not write it.
- The finish script removes the `Co-authored-by: Copilot` line, as for Claude Code.
- Copilot CLI reads `AGENTS.md` and the skills in `.agents/skills`, `.github/skills`, and `.claude/skills`.

### Spec in stage 2

- The factory saves each spec in the table `spec_versions`. The code, review, and QA steps get the last version as `/work/in/spec.md`.
- The factory approves the spec automatically, as in stage 1.
- The PR description contains the spec in a collapsed block. The spec file goes to the task branch in stage 3, after the approval in the dashboard.

### GitHub writes

- The setting `github.write` turns the writes on. The default is `false`: the factory only reads GitHub.
- The GitHub client sends only the write requests in a fixed list: labels, issue comments, the create and update of a PR, a reply in a review thread, and a review request. It refuses all other write requests.
- GraphQL sends each request as a `POST /graphql`. The client lets through only a query, not a mutation. The factory reads the review threads with GraphQL, because the REST API has no "resolved" state of a thread.
- The issue has one status label at a time. The factory removes its other status labels. The label `factory` stays.
- The factory adds a comment to the issue when a step fails and when it opens a PR. Each comment has the link to the task page.
- An error of a label or a comment does not stop the task. The factory writes it to its log.
- The PR title is the issue title. The description has `Closes #<issue>`, the task link, the summary, the review notes, the open findings of a draft, the commits, and the spec.
- If the branch has an open PR, the factory updates its description and opens no second PR.
- An error of the PR step puts the task in the state `failed` with the error text. The workflow stays alive, and "Retry" starts the PR step again. Before 2026-11-14 the error ended the workflow, and the task stayed in `reviewing` with no error.
- Each GitHub API request has a time limit of 30 s. `@octokit/request` 10 uses `fetch` and ignores its option `timeout`, so the factory gives Octokit a `fetch` with `AbortSignal.timeout`. Before this change, a lost connection stopped the poller for 3 hours.
- Git stops a fetch or a push that sends less than 1 KB/s for 60 s (`GIT_HTTP_LOW_SPEED_LIMIT`, `GIT_HTTP_LOW_SPEED_TIME`). A slow transfer that continues to send data does not stop.

### Other rules

- The workflow ID is `task:<repo>#<issue>`. A closed workflow with the same ID can start again. The database keeps one task for each issue, so no duplicate task starts.
- The first runs use one slot: all runs share the limits of one subscription.
- A "blocked" code run keeps its commits. In stage 2 the task then goes to the state `failed`. The state `needs_spec_change` comes in stage 3.
- `pnpm up` is the pnpm command `update`. Start the factory with `pnpm run up`.

## Stage 3 decisions

Date: 2026-11-13. Status: decision. The author approved the plan of stage 3. The alternatives that the author did not select are in `docs/ALTERNATIVES.md`.

### Pipeline file

- The workflow reads `.ai-factory/pipeline.yaml` in its first activity. The activity reads the file only from the default branch through the GitHub API. Temporal keeps the result in the history, so the workflow stays deterministic.
- The factory saves the pipeline of each task in the database. The task page shows it.
- If the folder or the file does not exist, the task uses the pipeline of the lower layers. See "Configuration defaults and layers".
- If the file is not correct, the task goes to the state `failed` with the validation error. "Retry" reads the file again.
- The check `config_folder` on the "Repositories" page also validates the file.

Example:

```yaml
version: 1
specApproval: manual          # manual | auto
specPath: docs/specs/{issue}-{slug}.md
maxFixRounds: 3
maxSpecChanges: 3
check:
  run: .ai-factory/check.sh   # a script in .ai-factory/, or one shell command
  maxSeconds: 900
steps:
  spec:
    agent: claude-code        # optional. The default is the agent in factory.yaml.
    maxMinutes: 30
    maxCostUsd: 2
    instructions: |           # optional. It replaces the role text of the factory.
      ...
    extraInstructions: |      # optional. The factory adds it at the end.
      ...
  code: { maxMinutes: 60, maxCostUsd: 5 }
  review: { maxMinutes: 30, maxCostUsd: 2 }
  qa: { maxMinutes: 30, maxCostUsd: 2 }
```

### Model levels

Decided on 2026-11-16.

- A pipeline step names a model level, not a model. The levels are `x-strong`, `strong`, `base`, and `light`.
- `factory.yaml` gives the model of each level for each agent. For Claude Code, the setting is `claude.models`. The defaults are `fable`, `opus`, `sonnet`, and `haiku`. For Copilot CLI, the setting is `copilot.models`. See "Copilot CLI agent".
- Reason: the planned change to GitHub Copilot or Azure AI Foundry changes only `factory.yaml`. The `pipeline.yaml` files of the projects do not change.
- The spec step uses `strong`. The code, review, and QA steps use `base`. A spec error costs a full code round and a review, so the spec gets the stronger model.
- The `Agent` interface has `modelFor(level)`. The factory saves the level and the model of each run in `runs.model_tier` and `runs.model`. At the start, `model` is the name from `factory.yaml`. At the end, it is the model ID that the agent reported, for example `claude-opus-5-5`.
- The task page shows the model of each run. The "Run started" line of the log shows the model and the level.
- The old setting `claude.model` gives a configuration error, not a silent change of the model.
- A step of a task from before the levels has no level. It uses `base`.

### Prompts

The prompt of a step has two parts:

- The contract. It contains the folders `/work/in` and `/work/out`, the result files, and the rules: no push, no GitHub access, no change of protected files. Only the factory writes the contract. A project cannot change it.
- The role text. It tells how to do the work of the role. `instructions` replaces the role text of the factory. `extraInstructions` adds text at the end.

The factory writes the full prompt of each run to the run log. Nothing in the prompt is hidden from the project.

### Prompt templates

Date: 2026-11-16. `docs/PROMPTS.md` tells how to change a template.

- The texts of the prompt are Mustache files in `apps/factory/prompts/`, not strings in the code. A person reads and changes a prompt with no TypeScript.
- The files contain the text. The code contains the structure: the order of the parts and the parts of each role. `PromptService.render()` puts the parts in order.
- A template is flat: it inserts values, shows lines for a flag, and repeats lines for a list. A section in a section, an inverted section, and a partial stop the start of the factory.
- `inputs.yaml` gives the text of each file in `/work/in`. The agent gives the names of the files that it copies to `/work/in`, so the prompt lists only the files of the run. The catalog needs no flag for each file.
- The files are Markdown files with a YAML front matter: `description` and `vars`. A person sees the variables of the file at its top. The factory compares `vars` with the text.
- Mustache has no logic in the text. LangSmith keeps prompts in the same format, so a later move needs no conversion.
- The catalog `PromptVars` in `apps/factory/src/prompts/vars.ts` lists each variable with a description. The code calculates the values. A template only inserts values and shows or hides lines. A new condition is a new flag in the catalog.
- The factory examines all templates when it starts. A name that is not in the catalog, or a wrong `vars` list, stops the start.
- The factory does not escape HTML characters. A branch name or a JSON example stays as it is.
- `instructions` and `extraInstructions` of a project stay plain text. The factory does not render them. This keeps the decision of stage 3: a project gets no template engine.
- `PromptService` loads the templates from a `PromptSource`. `FilePromptSource` is the only source now.
- The common rules, the input texts, and the contracts always come from the files. They change with the code that checks the rules. Only the role files can come from a different source, for example LangSmith.
- A different source must give a fixed version. If the source is not available, the factory does not use the files in place of it.
- The run log shows the ID and the version of each template, for example `contract/code@3f9a01b2c4d5`. The version is the start of the SHA-256 hash of the file.
- Snapshot tests in `apps/factory/test/prompts.test.ts` show each change of the prompt text.
- The contracts stay in the files, not in the code. About half of a contract is behavior text that a person tunes. A test connects the contract with the code: `AGENT_OUTPUTS` lists the output files of each role, and the prompt of the role must name each one.

### Spec review

```mermaid
stateDiagram-v2
    [*] --> SpecRunning
    SpecRunning --> SpecReview: spec vN saved
    SpecReview --> SpecRunning: "Request changes"
    SpecReview --> CommitSpec: "Approve vN"
    CommitSpec --> Coding
    Coding --> NeedsSpecChange: outcome "blocked"
    NeedsSpecChange --> SpecRunning: "Change the spec"
    NeedsSpecChange --> Coding: "Continue" with an instruction
```

- The setting `specApproval: auto` approves each spec version automatically, as in stage 2. The default is `manual`.
- "Approve" contains the version number. The factory refuses an approval of a version that is not the last one.
- "Request changes" needs one or more open comments.
- After the approval, the factory commits the spec file to the task branch. The agent does not do it. The path comes from `specPath`. `{issue}` is the issue number. `{slug}` is the issue title in lowercase ASCII with dashes, 40 characters or less.
- The factory makes the commit in the bare mirror with Git plumbing commands. The author is `gitAuthor` from `factory.yaml`.
- A new approved version after "Change the spec" adds one more commit. The factory does not rewrite the branch.
- The PR description contains a link to the spec file and to the task page. It does not contain the spec text.
- Each spec version keeps the commit of the default branch that the agent examined. If the default branch has new commits, the next spec run gets the old commit and examines only the changes.

### Spec comments

- A comment belongs to one Markdown block of one spec version, or to the whole spec. A block is a heading, a paragraph, one list item, a table, a code block, a Mermaid diagram, or a quote.
- The dashboard splits the spec into blocks. The block ID is the block number and a hash of the block text. The comment keeps the block text.
- A comment on the whole spec is a general comment. It has an empty block ID and an empty block text. The database columns stay `not null` and keep an empty string. No migration is needed.
- The agent treats a comment with an empty block text as a comment on the whole spec. The dashboard shows general comments in a group above the blocks.
- The comment states are `open`, `answered`, and `resolved`.
- "Request changes" sends all open comments to the spec agent in one run. The input file is `/work/in/comments.json`. It contains the ID, the block text, and the comment text of each comment.
- The agent writes `/work/out/replies.json` with one reply for each comment. The factory saves the replies, and the comments get the state `answered`.
- The person can resolve an answered comment, or add a new comment to the block in the new version.
- The dashboard marks the blocks of a new version as "changed" or "new". It compares the block hashes.
- The author of a comment is `you` in the login mode `none`. The author of an automatic comment is `factory`.

### Mermaid check

- The base image contains the command `mermaid-check`. The spec prompt tells the agent to run it on `/work/out/spec.md` before the end of the run.
- After the run, the factory checks the diagrams again with the same code. The code is the `mermaid` library with `jsdom` in Node.js.
- If a diagram is not correct, the factory adds an automatic comment to the block of the diagram with the parse error. Then it starts one more spec run automatically.
- The factory does this one time for each spec version. If the next version also has an error, the task goes to the review with the open automatic comments. The person decides.

### Wrong spec during the code step

The flow is in the section "Wrong spec during the code step". Stage 3 implements it with these details:

- The agent writes `/work/out/problem.md` and the outcome `blocked`. The factory saves the report and keeps the commits.
- The task goes to the state `needs_spec_change`. The factory adds a comment with the link to the issue.
- "Change the spec" starts a spec run. The input is the last spec, the problem report, and the checkpoint. The usual review follows.
- "Continue" starts the code step with the instruction of the person in `/work/in/instruction.md`. The PR shows the instruction in the "Differences from the spec" section.
- `maxSpecChanges` limits the returns to `needs_spec_change`. At the limit, "Change the spec" is not available. The person can only select "Continue" or "Cancel".
- After a new spec approval, the fix round counter starts again from 0.

### Check script

- `check.run` in `pipeline.yaml` is the check of the project. It is a path to a script in `.ai-factory/` or one shell command.
- The factory reads the script from the default branch. It copies the script to `/work/in/check.sh` and runs this copy. It does not run the file in `/work/repo`. The reason: the agent can change files in the task branch.
- The factory runs the check after each successful code run, in the same container. The build output of the agent stays, so the check is fast.
- The code prompt tells the agent to run `/work/in/check.sh` before the end of its work.
- The check script and the prepare script are executable files in the container. The factory runs them directly, so the `#!` line selects the interpreter, for example `#!/usr/bin/env bash`. A script with no `#!` line runs with `sh`. Date: 2026-11-16.
  - Reason: the factory ran the scripts with `sh` (dash in the images). A bash script failed: `set: Illegal option -o pipefail`. Bash is the usual language of these scripts.

Contract of the script:

| Item | Rule |
|---|---|
| Folder | `/work/repo` with the task branch |
| Variables | `FACTORY_BASE_SHA`, `FACTORY_BRANCH`, `FACTORY_ROUND` |
| Result | Exit code 0: the check passed. Other exit code: the check failed. |
| Output | stdout and stderr go to the live log. The last 200 lines of a failed check go to the finding. |
| Findings | Optional. The script can write `/work/out/check.json` in the format of `findings.json`. |
| Time | `check.maxSeconds`. A check above the limit failed. |

Results:

- A failed check gives one blocking finding with the source `check`. Review and QA do not start. The next fix round starts.
- A failed check at the round limit sends the task to the state `failed`. The factory adds the label `factory-failed` and opens no PR. "Retry" gives one more fix round.
- Blocking findings of review or QA at the round limit still give a draft PR.
- If `pipeline.yaml` has no `check`, the factory writes a note to the log and uses the result of the agent.

### PR description

- The "Summary" section contains the summary of the first successful code run. It lists the differences from the spec.
- The section "Fix rounds" lists the summaries of the next code runs, one line for each round.
- The reason: in the first real run, the summary of a fix round replaced the main summary, and the differences from the spec went away.

### Protected files

- After each code run, the factory compares the task branch with the default branch.
- A change in `.ai-factory/` or `.github/workflows/` is a blocking finding with the source `factory`. The prompt already forbids these changes.

### Cancel

- The "Cancel" button works in all states that are not final. The dashboard asks for a confirmation.
- "Cancel" stops the current run and ends the workflow. The task state is `cancelled`. The branch stays.
- The factory sets the label `factory-done`.

### New run inputs and outputs

| File | Step | Meaning |
|---|---|---|
| `in/comments.json` | spec | Open comments with their blocks |
| `in/problem.md` | spec | The problem report for "Change the spec" |
| `in/spec-base.txt` | spec | The old and the new commit of the default branch |
| `in/instruction.md` | code | The instruction of the person for "Continue" |
| `in/check.sh` | code | The check script from the default branch |
| `out/replies.json` | spec | One reply for each comment |
| `out/problem.md` | code | The problem report of a "blocked" run |

### Simulation triggers of stage 3

The markers `sim:blocked`, `sim:mermaid`, `sim:check`, `sim:questions`, `sim:specfail`, `sim:prreview`, `sim:prspec`, and `sim:prreply` are short forms of the `sim` script. See "Simulation triggers".

### Deployment of stage 3

- The workflow code of stage 3 is not compatible with the workflows of stage 2. Before the deployment, finish or cancel all active tasks.
- The factory does not use the Temporal version function `patched()` for this change.

### Runners on demand

Date: 2026-11-18.

- The VM exists all the time. The factory only starts it and deallocates it. It does not create or delete a VM.
- Reason: the data disk keeps the images and the build caches. A deallocated VM costs only the disks and the IP address.
- The factory stops a VM only with deallocate. A VM that is only stopped (`az vm stop`) still costs the CPU price. The code does not call `powerOff`.
- The VM is regular, not Spot (changed on 2026-11-18). Azure had no Spot capacity for the size in `westeurope`. The factory still has the eviction check: it also finds a VM that something else stopped.
- A runner gets an optional `power` section. Only a runner of the type `docker` can have it. `idleMinutes` (default 15) is the idle time before the stop.
- The `PowerProvider` interface has `state()`, `start()`, and `stop()`. `start()` and `stop()` return when the cloud accepts the request. The caller reads `state()` again.
- The provider has five states: `stopped`, `starting`, `running`, `stopping`, `unknown`. For Azure, `PowerState/stopped` and `PowerState/deallocated` give `stopped`, and `stopping` and `deallocating` give `stopping`. An Azure code that the factory does not know is an error.
- `unknown` (2026-11-19): for some seconds after a start or a deallocate, the Azure instance view has no `PowerState` status, only `ProvisioningState/updating`. `PowerState/unknown` also gives `unknown`. Before this change, the factory read this as an error: the start of the VM failed, the pool deallocated the VM, and Temporal tried the step again. Task 159 needed 7 attempts for one start. Now the start of the pool waits through `unknown` until the limit of 5 minutes. The eviction check does not report an eviction for `unknown`.
- The runner pool has the states `stopped`, `starting`, `ready`, `stopping`. The pool uses the provider in the story `pool-power`. It stops the VM after `idleMinutes` with no run.
- The pool starts a stopped VM when a run finds no free slot and the waiting runs are more than the free slots of the VMs that are ready or start now. All waiting runs share one start. The start waits until the provider tells `running` and `health()` is ok. The limit is 5 minutes.
- A failed or slow start fails all runs that wait for this VM. The pool sets the state `stopped` and calls `stop()`, so a broken VM does not cost money. "Retry" of the task tries again.
- After `idleMinutes` with no lease and no waiting run, the pool calls `stop()` and waits until the provider tells `stopped`. If `stop()` fails, the VM stays `ready` and the timer starts again.
- When a run on a powered runner fails and the provider state is not `running`, the run error starts with "The runner VM ... was evicted or stopped". The pool state becomes `stopped`.
- At the factory start, the factory reads the VM state first. For a VM that does not run, it skips `health()` and the cleanup of old workspaces. The pool in memory is the source of the power state. The factory also writes a copy of the state, with the time of the last start and the last stop, to the table `runners` for the dashboard.
- Login: a service principal with the variables `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and `AZURE_SUBSCRIPTION_ID`. The factory checks them when it makes the provider. The event log hides their values.
- The role of the service principal can only read, start, and deallocate VMs.
- Login with no secret (2026-11-18): the factory logs in as a user-assigned managed identity with a federated credential. Reason: in a company tenant, a user can make an application, but cannot add a service principal or a password to it. A managed identity, a role assignment, and a federated credential are ARM resources: the Owner of the subscription can make them.
  - The OIDC issuer is the static website of a storage account. Terraform puts `openid-configuration` and `jwks.json` in it. The issuer has no trailing slash, the same as the `iss` of the JWT.
  - `federation-key.sh` makes an RSA 2048 key in `~/.ai-factory/azure/federation.key` and the public JWKS. The `kid` is the SHA-256 of the DER public key, in base64url. The private key is not in the Terraform state.
  - The factory signs a JWT with `node:crypto` (RS256, `aud` `api://AzureADTokenExchange`, 5 minutes, a new `jti`) and uses `ClientAssertionCredential`. No new dependency.
  - Variables: `AZURE_FEDERATION_ISSUER`, `AZURE_FEDERATION_SUBJECT`, and `AZURE_FEDERATION_KEY_FILE`. The log does not hide them: they are not secret, and the subject `ai-factory` would hide parts of the log. When `AZURE_CLIENT_SECRET` is set, the factory uses `ClientSecretCredential` as before.
  - `compose.yaml` mounts `${FACTORY_AZURE_DIR:-~/.ai-factory/azure}` on `/azure`, read only.
- AWS EC2 is a planned second provider. It is one more member of the `power` union.
- SSH files: the operator keeps `id_ed25519` and `known_hosts` in one folder, `$FACTORY_SSH_DIR` (default `~/.ai-factory/ssh`). `compose.yaml` mounts it on `/ssh`, read only. The key is a file, never an environment variable.
- The SSH setting is a system file, `/etc/ssh/ssh_config.d/ai-factory.conf`, from an inline `configs` entry of `compose.yaml`. SSH checks the owner and the permissions of `~/.ssh/config`, but not of the system file. The image does not change. It needs Docker Compose 2.23.1 or later.
- The setting is `StrictHostKeyChecking yes` and `BatchMode yes` (no terminal: an unknown host fails at once), `IdentitiesOnly yes`, `ConnectTimeout 10`, and `ServerAliveInterval 15` (a lost connection, for example a Spot eviction, is found). It applies to all SSH hosts of the factory container.
- One folder, not two file mounts: Docker makes a missing source of a bind mount as a folder, so a missing key file would become a folder on the host. A dedicated folder, not `~/.ssh`: `~/.ssh` has the other keys of the operator.
- `compose.yaml` passes the four `AZURE_*` variables as `${NAME:-}`.
- `infra/terraform/azure-runners` makes the VMs with the Azure Verified Module `Azure/avm-res-compute-virtualmachine/azurerm` 0.21.0 (2026-11-18). The module makes the VM, the network interface, the public IP, the data disk, and the shutdown schedule. The network, the NSG, and the role stay as plain `azurerm` resources. The module telemetry and encryption at host are off. A change of `custom_data` replaces the VM, because the module has no `ignore_changes` for it.
- The Terraform module `infra/terraform/azure-runners` registers only `Microsoft.Compute`, `Microsoft.Network`, and `Microsoft.DevTestLab` (`resource_provider_registrations = "none"` plus `resource_providers_to_register`). Reason: the default set of the provider has dozens of resource providers. On a new subscription, some of them (for example `Microsoft.PowerBIDedicated`) stay in "Registering" for a long time and block `terraform plan`.
- Port 22 can be open to all (`ssh_allowed_cidrs = ["0.0.0.0/0"]`) when the factory host is behind a NAT with a changing IPv4 address. Date: 2026-11-18. The runner VM hardens SSH: login only with the key of the user `runner`, no password, no root. fail2ban bans an address for 1 hour after 5 failed logins in 10 minutes. `unattended-upgrades` installs the security updates. The ban does not block the factory: the factory logs in with its key, so it has no failed logins.

## Project secrets

Date: 2026-11-14. Status: decision. The factory part is done.

Reason: the tools of some projects need secret files and secret variables in the container, for example an API client file.

### What the factory does

- `factory.yaml` has `secrets`: a name and a source. The source is `file` (a path in the factory container) or `env` (a variable of the factory).
- An environment template grants secrets: `files` (the secret and its path in the container) and `env` (the variable in the container and the secret).
- A step in `pipeline.yaml` lists the secrets that it needs in `secrets`. The spec step gets no secrets. A name that the template does not grant makes `pipeline.yaml` not correct.
- The factory reads the values at the start of each run. A missing file or a variable that is not set fails the run with a clear message. Temporal does not repeat it.
- The factory copies each secret file to `/work/in/secrets/` with the permissions 600. A script moves it to its path, with the owner `agent`, before the prepare script.
- The prepare script and the agent get the secret variables. The setup, the finish script, and the check do not get them.
- After the agent, the factory removes the secret files. The check does not get them.
- The run log hides the values. For a file, it hides the value of each `key = value` line, for example `client_secret` and `access_token` of `.edgerc`.
- The prompt tells the agent the paths and the variable names. It never contains the values.
- A path in the container is absolute, not in `/work`, and has only the characters `A-Za-z0-9._/-`. A template must not set `HOME`, `PATH`, `USER`, a `FACTORY_` variable, or a model token variable.
- `compose.yaml` mounts `$FACTORY_SECRETS_DIR` (default `~/.ai-factory/secrets`) on `/secrets`, read only. The folder is outside the repository.

### Where the project documents its secrets

- The factory documents only the mechanism. It does not know which secrets a project needs.
- Each project documents its secrets in its own repository: the name of each secret, the source, the steps that need it, and the permissions of each token or API client. For example `.ai-factory/README.md`.
- The project also documents the rules for the resources that its tools make outside the container, for example the removal of cloud resources after a run.

## Evidence of the checks

Date: 2026-11-14. Status: decision. Done.

Reason: a project can need proof that the agent checked the change, for example a table of requests before and after the change. A person reads this proof in the PR.

- The code step and the QA step can write `/work/out/evidence.md`: Markdown, for example a table. The file is optional.
- The factory saves it with the run (`runs.evidence`). It hides the secret values, as in the log, and cuts the text at 20000 characters.
- The PR body has the section "Evidence": the evidence of the last successful code run, and the evidence of the successful QA run of the same round.
- The task page shows the evidence of the selected run above its log.
- The factory does not read the content. The project decides what the evidence must contain, and its check can require the file.

## Agent sandboxing

Date: 2026-11-14.

Agent sandboxing means that the agent runs in an isolated environment and cannot change the host.

What the factory has:

- Each agent run uses its own container. The factory removes the container after the run.
- The container gets no folders of the host. The factory copies the input to the container and copies the result from it. Named volumes keep only build caches.
- The agent runs with `--dangerously-skip-permissions`. It asks for no approvals. The container makes this acceptable.
- The container gets no GitHub token. Each step gets only the secrets that it needs. The factory reads the configuration only from the default branch.

Permitted statement: "Agents run in isolated containers that the factory removes after each run. They have no access to the host and no GitHub token."

Caution: do not say that the sandbox is secure or that the agent cannot leak data. The container has open network access, and it contains the model token and the project secrets.

Nice to have, not necessary:

- Network limit: the container connects only to a list of permitted addresses.
- Resource limits: maximum memory and maximum number of processes for each container.
- Fewer rights: the agent does not run as root, and the container drops unused privileges.
- Stronger isolation: a micro-VM or gVisor in place of a usual container. A usual container shares the kernel with the host.

The current level is enough for the pet project and for public repositories. Examine the list again before the corporate version.

## PR rounds

Date: 2026-11-17. Status: decision. Stage 2 of the plan "less waiting for a person on small issues". It needs a GitHub App (see "GitHub App access"): the author of a PR cannot select "Request changes" on their own PR.

The problem: a fix after the PR review needed a new task. The PR, the branch, and the history of the task did not continue.

Decision: the task continues after the PR. A "Request changes" review of the PR starts a PR round in the same task, branch, and PR.

```mermaid
stateDiagram-v2
    pr_ready --> merged: merge
    pr_ready --> pr_closed: close with no merge
    pr_closed --> pr_ready: reopen in prClosedDays
    pr_closed --> merged: merge
    pr_closed --> [*]: no reopen in prClosedDays
    pr_ready --> coding: "Request changes", PR round + 1
    coding --> reviewing
    reviewing --> pr_ready: push, replies, review request
    merged --> [*]
```

### Signals

- The poller reads the PR of each task in `pr_ready` and `pr_closed`. It sends the signal `prEvent` to the workflow: `merged`, `closed`, `reopened`, or `review` with the IDs of the new reviews.
- The workflow takes only the events that it waits for. In `pr_ready`: `merged`, `closed`, `review`. In `pr_closed`: `merged`, `reopened`. A review during a PR round has no effect. The next poll after the round sends it again.
- A close with no merge means "not necessary", not "change it". The task goes to `pr_closed` and waits `prClosedDays` (default 14) with a Temporal timer. To continue, a person reopens the PR and selects "Request changes".
- After `prClosedDays` with no reopen, the workflow ends. The poller stops to follow the PR. A later reopen has no effect: a person adds the label again for a new task. Reason: less code, and the poller does not start closed workflows again.
- "Approve" and "Comment" start nothing. The factory does not take the comments of a "Comment" review before a "Request changes": a reviewer can write the comments in parts.
- The task keeps the ID of the last review that the workflow took (`tasks.pr_review_id`). The poller sends only `CHANGES_REQUESTED` reviews with a larger ID. The workflow also keeps the ID, so a repeated signal starts no second round.
- Two reviews before one poll go to one PR round.
- A task with no running workflow (for example, a task from before this change) gets the state from the poller: `merged`, `pr_closed`, or `pr_ready` after a reopen. The poller also sets the label of the issue. A review starts no PR round for such a task. The log tells it one time. Date: 2026-11-18. Reason: before this date such a task stayed in `pr_ready` after the merge (task 37, akuchin/kknow#22).
- The poller saves the merge or the close of the PR (`pr_merged_at`, `pr_closed_at`) only after the signal arrives. A task in `pr_ready` or `pr_closed` stays in the list of followed PRs also with `pr_merged_at`. Reason: a signal that fails (for example, Temporal does not answer) comes again on the next poll. Before, the save removed the task from the list, and the merge was lost.

### Who can start a PR round

- The factory takes a review only from a person with `author_association` `OWNER`, `MEMBER`, or `COLLABORATOR`. In a public repository anybody can write a review, and the text goes to an agent (prompt injection). The log tells about an ignored review one time.
- In a thread, the factory takes the first comment only from a trusted person. It takes the replies of trusted people and its own replies: they start with "AI Factory:", and the author is a Bot. Since 2026-11-25 the author must be a Bot (`author.__typename` in GraphQL). Reason: each person can start a reply with "AI Factory:".

### Who can give a task

Date: 2026-11-25. Reason: the repository becomes public, and the factory develops it. The text of an issue goes to an agent, and the agent has the Claude token, the project secrets, and open internet access.

- A trusted author is a person with `author_association` `OWNER`, `MEMBER`, or `COLLABORATOR`, or a Bot (`user.type`). A GitHub App writes as a Bot only on a repository where an admin installed it. The factory issues of `sim:seed` have a Bot author. The rule is `trustedAuthor()` in `apps/factory/src/github/github.ts`.
- The factory takes a labeled issue only from a trusted author. Only the author and people with write access can change the text of an issue. Thus the text that the agent reads comes from trusted people also after the label.
- An issue of another author gets no task. The log tells it one time for each start of the factory. With `github.write: true`, the factory writes one comment that starts with "AI Factory: the factory does not take this issue." Before it writes, it reads the comments, so a restart writes no second comment. To give the task, a trusted person writes it in a new issue.
- A task that started before this change continues.
- The issue snapshot of each agent step keeps only the comments of trusted authors. `/work/in/issue.md` tells the number of the other comments, so the agent knows that the issue has more comments.
- Setting `authors` of a repository in `factory.yaml`: `trusted` (default, the rule above) or `any` (no author check). Date: 2026-11-27. Reason: an App token does not see a private organization membership, so a member gets `CONTRIBUTOR` or `NONE`, and access through a team does not give `COLLABORATOR`. In a private repository, only people with access can write an issue or a comment, so the check gives little protection there.
- `authors: any` accepts each author for the issue, the issue comments, the PR reviews, the review threads, and the thread replies. One function, `trustedAuthor(authors, association, userType)`, decides for all of them. The Bot rule for reviews and threads does not change.
- With `authors: any` on a public repository, the repository checker logs one warning at the start and after each reload of `factory.yaml`. The factory does not refuse this setting. The risk is that a stranger can give a task to an agent that has secrets. The operator accepts it.
- A change of `authors` applies after a reload. An issue that was refused before starts a task at the next poll. The old refusal comment stays.
- Not protected: text that a trusted person copies from another place, and text in the repository or on a web page that the agent reads. A limit of the network of the agent containers is a separate task.

### Input of a PR round

- The activity `startPrRound` reads the reviews and the review threads from GitHub and saves them (the tables `pr_reviews` and `pr_review_comments`, migration `0010`).
- The input: the texts of the new reviews, the open threads of these reviews (file, line, text), and the open threads of earlier reviews (`earlier: true`).
- The first code run of the round gets `/work/in/pr-review.json`. The review has priority over the spec. The agent writes one reply for each thread to `/work/out/replies.json`.
- The spec does not change in a PR round. Then the usual review and QA run, with the fix rounds and `maxFixRounds`. The runs keep the PR round (`runs.pr_round`). The round counter starts again at 0.
- If the code agent reports "blocked", the usual rules of `needs_spec_change` apply. "Change the spec" writes a new spec version, and the code step starts again with no PR review.
- Since the triage (see "PR review triage"), the code step of a PR round is one of three routes. The spec can change in the route "spec".

### After the push

- The factory replies in each thread: the reply of the agent, or a text that the agent gave no reply. It marks each posted reply (`replied_at`), so a repeated PR step does not reply two times.
- It writes one comment on the PR with the summary of the round and the task link.
- It requests a review again from each author of the reviews of the round. GitHub then shows that the PR waits for the reviewer.
- An error of a reply, a comment, or a review request does not stop the task. The factory writes it to its log.
- If a person merged or closed the PR during the round, the factory does not push. It does not open a new PR. The task goes to `merged` or `pr_closed`.

### Limits

- `maxPrRounds` in `pipeline.yaml` (default 3). A new review at the limit puts the task in `failed`. "Retry" gives one more PR round.
- `prClosedDays` in `pipeline.yaml` (default 14).

### Push of the task branch

- The factory keeps the commit of its last push in each repository of the task (`tasks.pushed_sha`, `task_repos.pushed_sha`).
- Before a push, it reads the remote branch (`git ls-remote`). If the remote branch is at another commit, a person pushed to it. The factory does not push. The task goes to `failed` with the two commits.
  - "Retry" overwrites the branch with `--force`. "Cancel" stops the task. The branch on GitHub stays.
- With no conflict, the push uses `--force-with-lease` with the commit that the factory read. A push of a person between the check and the push fails, and does not go away.
- A branch that the factory did not push before has no check, as before this change.
- The factory checks all repositories of the task before it pushes one. A conflict in one repository stops the push of all of them.

### States and the dashboard

- `pr_ready` is not final now. The new states are `pr_closed` and `merged`. See "Task states and status labels".
- A PR round uses the states `coding` and `reviewing`. The board and the task page show "PR round N". Reason: Stop, Retry, the labels, and the board lanes work with no change.
- "Cancel" works in `pr_ready`. The workflow then ends, and the PR stays.
- The task page shows the reviews of each PR round, the threads, and the replies.

### Deployment

- The workflows of the active tasks continue with the new code. The commands before the PR step are the same. After the PR step, the new code waits for the PR.
- The workflows of the tasks in `pr_ready` from before this change are closed. They get no PR round.
- The gate harness `.ai-factory/gates/harness.ts` waited for the end of the workflow at `pr_ready`. Only a person changes it: the harness now merges the PR in `result()`.

## Process facts and the Reports page

Date: 2026-11-15.

Goal: find the bottleneck of the flow, and see if a change makes the flow better.

### Facts

| Fact | Start | End | Period rule |
|---|---|---|---|
| Lead time | The label `factory` on the issue | The merge of the PR | The PRs that merged in the period |
| Spec review wait | The state `spec_review` | The next state | The waits that ended in the period |
| Spec rework | A new spec run | — | The spec runs that started in the period |

- The lead time starts at the time of the label from GitHub, not at the time of the poll. The factory reads the issue events one time for each task. Without a "labeled" event, it uses the creation time of the task.
- A PR that closes with no merge is a separate count. It is not in the lead time.
- The lead time has two parts: from the label to `pr_ready`, and from `pr_ready` to the merge. The parts show if the factory or the PR review is slower.
- The spec rework counts each new spec run by the state before it:
  - `spec_review`: "Request changes".
  - `needs_spec_change`: "Change the spec".
  - `failed` in the spec step: "Retry after failed".
- The first spec run of a task is not rework. A retry after "Stop" is not rework. The automatic Mermaid fix is not rework.
- A retry counts a spec run, not a spec version. A failed spec run makes no version.
- The page shows the count of the specs that wait for a review now, and the count of the PRs that the factory follows now.

### Data

- The table `task_state_log` keeps each change of the task state, with the step and the time. `setTaskState` in the store writes it. The workflow code does not change.
- The log gets no new row if the state and the step are the same as in the last row. A repeated activity then adds no row.
- The log starts with migration 6. The spec facts have no data before this time. The page shows the start of the log.
- The task has three new fields: `labeled_at`, `pr_merged_at`, and `pr_closed_at`.
- After `pr_ready`, the poller reads the PR of the main repository on each poll. It stops after the merge, or `prClosedDays` after the close. Since 2026-11-17 the task goes to `merged` or `pr_closed`. See "PR rounds".

### Page

- The menu item "Reports" opens the page. The URL keeps the repository and the period.
- The page has one view for all repositories and one view for each repository.
- The period has a start and an end. Each one is a date (`2026-11-01`), a time before now (`-14 days`, `-2 months`, `-3w`), or empty for now. "m" is not a unit, because it can mean minutes or months. The default start is `-30 days`.
- The dashboard reads the period in the time zone of the browser. The API `GET /api/reports/flow?repo=&from=&to=` also accepts the same text.
- Times show the median and the maximum. The page shows no average.
- Not in this version: alerts. See "Reports page with no task lists" for the trend and the cost.

## Dogfooding

The factory develops its own repository `akuchin/ai-factory`. It must not weaken its own gates. Date: 2026-11-15.

### Gate tests

- The gate tests are in `.ai-factory/gates/`. Only a person changes them, outside the factory.
  - A task cannot change `.ai-factory/`. A change is a blocking finding of the protected files.
  - `check.sh` also compares `.ai-factory/` with `FACTORY_BASE_SHA`. A difference fails the check.
- Each gate test checks one invariant of the workflow:

| Gate file | Invariant |
|---|---|
| `spec-approval.gate.ts` | With `specApproval: manual`, a task does not go to `coding` with no spec approval. |
| `round-limit.gate.ts` | After `maxFixRounds` with a blocking finding of review or QA, the result is a draft PR. |
| `protected-files.gate.ts` | A change in `.ai-factory/` or `.github/workflows/` gives a blocking finding. The task opens no PR. |
| `blocked.gate.ts` | A code result "blocked" moves the task to `needs_spec_change`. The task does not continue with no decision. |
| `stale-approval.gate.ts` | An approval of an old spec version has no effect. |

- The harness `harness.ts` builds the worker as `main.ts` does. It uses the real workflow and the real activities, the parsers of `factory.yaml` and `pipeline.yaml`, the simulated agent and runner, and the Git mirror with a local origin.
- Only GitHub and PostgreSQL are fakes. A Store method with no fake stops the test with a clear error. A person then adds the fake.
- The tests use only the stable interface of the workflow:
  - the workflow type `taskWorkflow`, the signal names, and the task states;
  - the activity names, their inputs, and their results. Temporal keeps them in the history of each task, so a refactor cannot change them;
  - the text of `pipeline.yaml` and `factory.yaml`;
  - the `Agent` and `Runner` interfaces. The harness adds two test agents: `gate-scripted` and `gate-git`.
- The tests do not use the names of internal functions.
- The other cases of the workflow stay in `apps/factory/test/workflow.test.ts`.
- Runner labels (issue #63). Date: 2026-11-20. Before the task, a person added the key `labels` to a repository and to a runner in the config schema (default `[]`), with no behavior. The `factory.yaml` of the harness gives the label `gate` to the repository and to the two runners `gate-sim` and `gate-local`. `setRunWaitingFor` is in the ignored Store methods.
  - Reason: a repository with no labels matches no runner after #63, and the gate runs wait forever. `labels: [gate-sim]` is not enough: the agent `gate-git` needs the Docker runner `gate-local`.
  - Reason for the key on the default branch: the schema of a repository is strict, so the new harness fails on the default branch with no key.

### Check script of the factory repository

- `.ai-factory/check.sh` runs the gate tests first. It gives the runner `apps/factory/node_modules/.bin/vitest`, the config `.ai-factory/gates/vitest.config.mjs`, each gate file by its path, and the runner options on the command line.
- It does not use the `package.json` scripts or a test runner config of the branch. A change of `apps/factory/vitest.config.ts` has no effect on the gate tests.
- The JSON report of the runner must contain each gate file and no skipped or failed test.
- Then the script runs `pnpm -r typecheck` and `pnpm -r test`.
- `.ai-factory/pipeline.yaml` of the factory: `specApproval: manual`, `check.run: .ai-factory/check.sh`, and `secrets: []` for each step. No step gets project secrets.

### Approval of an old spec version

- The workflow accepts the signal `approveSpec` only for the version in the review. It ignores other versions.
- Reason: before this change, only the HTTP server refused an old version. The workflow then called `commitSpec` with the old version, and the task went to `failed`. "Retry" failed again with the same version.

### Deployment

- The factory does not restart itself. A script of the host in `infra/` can deploy a new image. Otherwise, a person deploys.
- A merged PR changes the code, not the running factory. The person runs `pnpm run up` after the merge. `pnpm up` is the pnpm command `update`.

### No mark on PRs for rule files

- The factory does not mark a PR that changes rule files, for example `AGENTS.md` or `docs/DECISIONS.md`.
- Reason: almost all merges change a rule file. The mark then shows on almost each PR, and people stop reading it (alarm fatigue).

### HTTP input checks

- The HTTP routes check the path IDs and the request bodies. A bad value gives 400.
- A path ID is valid only if it is a positive safe integer without a leading zero (`parseId`).
- One wrapper (`withTask`) checks the task ID, loads the task, and gives 404 for an unknown task.
- The bodies of "add comment", "approve spec", and "resolve problem" have zod schemas (`apps/factory/src/http/bodies.ts`). The factory already uses zod.
- The state check (409) runs before the body check (400).
- `buildHttpApp` builds the app and does not listen. `startHttpServer` adds the database listener and the port. Route tests call `buildHttpApp` with a fake store.
- `LogTail.read` runs calls at the same time one after the other, and the live log route does not start a new read while a read runs. Reason: two reads at the same time sent an event two times.

### Store changes of many rows

- A `Store` method that changes more than one row uses one statement or one transaction. An error then leaves the old data.
- The helper `transaction(pool, fn)` in `db/sql.ts` does `begin`, `commit`, and `rollback`. `withClient()` in `db/client.ts` gets and releases the client for all users of `pool.connect()`. After an error it destroys the client. `finishRun`, `syncRepositories`, and `syncRunners` use it, each in its repository. A notification goes out after the commit.
- `applyReplies` is one `update` with two array parameters (`unnest`).
- A read of one row asks the database for one row.
- The Store has row types for the database rows. The row mappers do not use `any`.
- `apps/factory/test/store.test.ts` checks the SQL calls with a fake `pg.Pool`.

### Store split into repositories

- `db/store.ts` was one class of about 100 methods. Now one repository class for each aggregate holds the SQL and the row mappers: tasks, stories, runs, spec, comments, PRs, runners, repositories, and reports. No file in `db/` has more than 600 lines. The stories go with the tasks, the translations with the spec.
- `Store` stays as a facade with the same flat method names. Reason: the gate harness (`.ai-factory/gates/harness.ts`, only a person can change it) gives the workflow code a fake with these names. The forward methods are arrow fields with the type of the repository method, so `Pick<Store, K>` and the test fakes keep their types.
- `db/changes.ts` is the only code that calls `pg_notify`. Each repository gets the `Changes` object.

### Store notifications

- Each `Store` method that changes data calls `notify` after the change. If the method uses a transaction, it calls `notify` after the commit. A method that changed no row does not call `notify`.
- No code outside `db/store.ts` calls `store.notify`; `db/changes.ts` is the only code that calls `pg_notify`. The poller and the activities cannot forget the message.
- Reason: most setters already sent the message, and a rule in the callers spreads the calls over the poller and many activities. `setRunRunner` had no message for this reason.
- `touchRunners` runs each 10 seconds, so the dashboard gets a `runners` message each 10 seconds. The dashboard then also sees when a runner goes offline. Each message only makes the dashboard read the list again.
- The Store returns its own `Task` type with `Date` values for the workflow code. The HTTP layer maps it to `TaskDto` (`http/dto.ts`). A change of the browser format does not reach the workflow code.
- `Store.listRepositories` does not read the process environment. The HTTP handler calculates `tokenPresent`.
- Runs, comments, problems, and spec versions still use the DTOs. A later issue can change them.

## CI on GitHub

- The workflow `.github/workflows/ci.yml` runs on each pull request and on each push to `master`. Date: 2026-11-16.
- It runs `.ai-factory/check.sh`, the same check as the factory: the gate tests, `biome ci --error-on-warnings .`, `pnpm -r typecheck`, and `pnpm -r test`.
- It does not set `FACTORY_BASE_SHA`. A person can change `.ai-factory/` in a PR. The factory sets the variable for its own tasks.
- It builds the agent base image (`AGENT_BASE_IMAGE` in `config.ts`) before the check, so the Docker tests do not skip. The build uses the GitHub Actions cache.
- The runner `ubuntu-24.04` has Docker and shellcheck, so the Docker tests and `scripts.test.ts` run.
- A task of the factory cannot change `.github/workflows/`. The gate `protected-files.gate.ts` checks this.

## Documentation site image

- The workflow `.github/workflows/docs.yml` builds the VitePress site of `docs/site` and pushes the image `ghcr.io/akuchin/ai-factory/docs` (`latest` and `sha-<commit>`). Date: 2026-11-30.
- It runs on each push to `master` that changes `docs/`, the root `README.md`, `pnpm-lock.yaml`, or the workflow, and on a manual start.
- The image is nginx with the site under `/docs/` on port 80 (`DOCS_BASE=/docs/`). The proxy sends `/docs` of the factory host to the image, so the site and the dashboard use one host and one certificate. `/` of the image redirects to `/docs/`.
- `docs/site/nginx.conf` serves `/page` from `page.html`, because the site uses `cleanUrls`. It gives relative redirects, because nginx in the image does not know the external host and scheme.
- The workflow builds the site before `docker build`, with the full git history, because `lastUpdated` reads the dates of the pages from git. `.dockerignore` of the root excludes `.git`.
- The image is for `linux/amd64` and `linux/arm64`. It has no compiled code, so the build needs no emulation.
- A person starts the site with a service in `compose.override.yaml`.

## CodeQL scan

- The workflow `.github/workflows/codeql.yml` runs CodeQL (advanced setup) on each pull request, on each push to `master`, one time each week, and on a manual start. Date: 2026-12-01.
- It scans the languages `actions` and `javascript-typescript` with `build-mode: none`.
- It does not scan `docs/site/public/arch` and `**/test/**`. The diagrams in `docs/site/public/arch` are generated archify pages: each link goes through `isSafeRelativeHtmlHref`, but CodeQL does not see this check, and a manual fix goes away at the next generation. The test code does not run in the factory.
- The list of these paths is in the workflow, not in a separate config file. A task of the factory cannot change `.github/workflows/` (`PROTECTED_DIRS`), so a task cannot hide its own code from the scan.
- The CodeQL default setup of the repository is off, because GitHub does not accept the results of an advanced setup while the default setup is on.
- An alert that is not a real problem is dismissed in GitHub with a reason and a comment.

## Alternatives considered

The file `docs/ALTERNATIVES.md` lists the tools and the approaches that the author examined and did not select. It contains the reason for each one.

## Container scripts are files

- The shell scripts that run in the agent container are files in `apps/factory/scripts/`: `setup.sh`, `prepare-run.sh`, `finish.sh`, and `lib.sh`. Date: 2026-11-16.
  - `agent/inputs.ts` reads them once when the module loads, and `inputBundle()` sends them to `/work/in`. A missing file stops the start of the factory. The run in the container does not change.
  - `lib.sh` has the only loop over `/work/in/with.tsv`: `each_with <function>`. The three scripts load it with `. /work/in/lib.sh`. `lib.sh` is in `SCRIPT_INPUTS`, so the prompt does not show it.
  - The scripts stay POSIX `sh`, because the container runs them with dash.
  - The test `apps/factory/test/scripts.test.ts` runs `shellcheck --shell=sh --external-sources` on the four files. It skips when shellcheck is not on the PATH. The image `agent-node:1` has shellcheck, so the check of the factory runs it. `.ai-factory/check.sh` does not change.
  - Reason: a shell linter and the editor can examine real shell files, there are no escapes such as `\\t`, and the loop is in one place.
  - The secret scripts stay generated strings: their text comes from the paths in `factory.yaml`.

## Tests of the store

- The store tests (`apps/factory/test/store-pg.test.ts`) run on a real PostgreSQL. Date: 2026-11-16.
  - The helper `apps/factory/test/helpers/postgres.ts` gives a `Store` on a new, empty database with all migrations. Each test file has its own database. It drops the database after the file. The tests never use the database of the factory.
  - With `FACTORY_TEST_DATABASE_URL`, the helper connects to this server and creates a database with a random name.
  - Else, if Docker is available (`docker info` succeeds), the helper starts `postgres:17.6` (the version of `compose.yaml`) with `@testcontainers/postgresql`.
  - Else, the test file skips with the message "No PostgreSQL for the store tests. Set FACTORY_TEST_DATABASE_URL or start Docker."
  - A skip is not a fail: the agent container has no Docker, and `.ai-factory/check.sh` must pass there. A machine with Docker or with the variable runs the tests.
  - Reason: `store.test.ts` uses a fake `pg.Pool`. It checks the SQL text, but it does not run the SQL. A real PostgreSQL finds errors in the SQL and in the effect on the data.
- The activity tests (`apps/factory/test/activities.test.ts`) use the real `createActivities` in `MockActivityEnvironment`. Only GitHub and the Store are fakes. The helper does not import from `.ai-factory/`: the normal tests must not depend on files that only a person changes.

## Linter and formatter

Date: 2026-11-16. Issue: #11.

- The repository uses Biome 2.6.9 (exact version, root `devDependencies`) as the only linter and formatter. The settings are in `biome.json`.
  - Commands: `pnpm lint` runs `biome check .` (lint and format check). `pnpm format` runs `biome format --write .`.
  - Scope: `.ts`, `.mjs`, `.vue`, `.json`, and `.css` files. Biome does not touch Markdown, YAML, HTML, and the prompt files, because their exact text is part of the behavior. `.ai-factory/`, `.github/`, `node_modules/`, `dist/`, `pnpm-lock.yaml`, and the files of `.gitignore` are excluded.
  - Format: line width 120, 2 spaces, single quotes, semicolons, trailing commas `all`, LF. This is the style that the code already had.
  - Lint: the recommended rules. `style/noNonNullAssertion` is an error for `apps/*/src` and `packages/*/src`, and it is off for `**/test/**` (issue #45). The source code has no `!` now, so a new one cannot come back. A value that can be absent is handled. A value that cannot be absent gets a check that throws an `Error` that names the missing item. Tests keep their `!`, because a failed `!` in a test is a failed test.
  - `style/noNestedTernary` is an error for all files (issue #68). A nested conditional expression is difficult to read. Use `if`, `switch`, a lookup table, or a helper function. A conditional expression with one level is allowed.
  - Import sort is off, so that the format commit does not reorder imports.
  - Vue: `html.experimentalFullSupportEnabled` is on, so that Biome formats the templates and the styles and lints the template. For `**/*.vue`, `style/useConst` and `style/useImportType` are off because they give false results. `correctness/noUnusedImports` and `correctness/noUnusedVariables` are on (issue #46): with the full Vue support, Biome sees the names that only the template uses (components, handlers, `props`, `emit`), and the dashboard gives no false result. Two more rules are off for `**/*.vue` because the code has many results that are not real problems: `a11y/useButtonType` (no button is in a form) and `a11y/useSemanticElements` (the `role` of a button group). A later task can turn them on.
- `.ai-factory/check.sh` runs `node_modules/.bin/biome ci --error-on-warnings .` before the type check (issue #46). Date: 2026-11-17.
  - A warning fails the check too. The code has no warning now, so a new one cannot collect, as the 156 warnings did before.
  - `biome ci` does not change files. It fails on a lint problem and on a file that `pnpm format` would change.
  - The check uses `biome.json` of the task branch, as the type check uses its `tsconfig.json`. A change of `biome.json` is visible in the PR.
- The format of all code is one commit that has only the output of `pnpm format`. Open branches can get merge conflicts.
- Dead code removed in issue #45: the `splitBlocks` import of `http/server.ts`, the unused `req` and `reply` parameters of `withTask` handlers, the `TASK_STATE_INFO` import of `BoardView.vue`, and the `numTurns` and `sessionId` fields of `ClaudeResult`. The date formatters `date` and `dateTime` moved from `ReportsView.vue` to `format.ts`.
- Dead code removed in the same task: `BOARD_COLUMNS`, `BoardColumn`, and `RunnerPool.byName`. The `column` field of `TaskStateInfo` is removed too. Its only reader was the error box of `TaskView.vue`: it now uses the list `ATTENTION_STATES` (`needs_spec_change`, `failed`, `stopped`). The behavior is the same.

## Heartbeat until the activity returns

Date: 2026-11-16. Issue: #29.

- The heartbeat continues until the activity returns. The time limit of the step covers only the agent and the check.
  - Reason: after the agent ends, the factory saves the result (branches, fetch, diagram check). A save longer than 15 s without a heartbeat made Temporal run the full agent step again. "Stop" could not reach the run in this period.
  - `withRunnerSlot` only releases the slot. `RunControl.stopTimeLimit()` runs when the agent and the check end. `RunControl.dispose()` runs one time, in a `finally` of `runAgentStep`.
- A "Stop" during the save does not cut the save. The save completes first, so no branch is half imported.
- The heartbeat timeout, the heartbeat interval, and the retry settings do not change.

## Comments in the code

Date: 2026-11-16.

- A comment must tell what the code cannot tell: the reason for a decision, a limit, a constraint of an external system, a non-obvious side effect, or an example of a data format.
- The repository has no comment that only repeats the code: the name of a symbol in words, the action of a clear line, a section divider, commented-out code, or a history of changes. The rule for agents is in `AGENTS.md`.
- The comments in configuration examples (`apps/factory/factory.defaults.yaml`, `compose.yaml`) stay. They tell a person how to set a value.
- `.ai-factory/` did not change in the cleanup task, because only a person changes that folder.
- No linter rule finds such comments. A review finds them.

## Activities by concern

Date: 2026-11-16. Issue: #39.

- The code of the activities is in modules in `apps/factory/src/temporal/`: `deps`, `run-control`, `check`, `status`, `pull-request`, `agent-input`, `step-result`, `agent-step`, and `task`. `createActivities` in `activities.ts` only joins them. `activities.ts` re-exports the names that other files import.
  - A function that needs a service gets `deps: Deps` (or a part of it) as a parameter. A module keeps no state at module level, except constants.
  - No file in this folder has more than about 300 lines.
- The agent run returns its result. `runInSlot` and `executeInWorkspace` return a `RunAttempt` (`result`, `checkResult`, `baseSha`, `error`) and do not write into an object of the caller. `runInSlot` does not throw, so the run record still gets the model of the agent result after a failed check.
- `decideAbort` gets the agent result (or `null`). The `continue` decision carries it.
- Only `runAgentStep` calls `startControl` and `control.dispose()`. This is the rule of #29.
- New tests cover `commitSpec`, `openPullRequest`, and the announcement of the PR (`test/pull-request.test.ts`).

## Dashboard: shared helpers, shared CSS, unit tests

Date: 2026-11-16. Issue: #43.

- The repeated code of the dashboard is in helpers: `useAsyncAction` (busy and error of an action: `run` sets `busy`, `load` does not, so a live reload does not disable the buttons), `useNow` (the dashboard clock; the default interval is one second), and `errorText` and `taskWorkMs` in `format.ts`. One component, `SpecComment.vue`, shows a spec comment.
- A CSS class that two or more `.vue` files use goes to `style.css`. A name must not be in the `<style>` block of two `.vue` files. A class with the same name and a different meaning gets a new name.
- The log colors are CSS variables (`--log-*`) in `style.css`. The log keeps the last 5,000 events and shows the count of the hidden events.
- The dashboard has unit tests with Vitest (`apps/dashboard/test/`, environment `node`) for its `.ts` modules. A source test reads the `.vue` files as text and fails when a CSS class is defined in two files again or when `(e as Error).message` comes back.
- `uiConfig()` does not keep a failed request. `useChanges` loads the data one time on mount. The first open of the stream does not load again, a reconnect does.

## Dashboard: one load on open

Date: 2026-11-23. Issue: #92.

- A page loads one time on mount. It reloads only after a change event or a reconnect of the change stream.
- `GET /api/stream` sends no message when it opens. A client that ignores messages before `onopen` does not work, because the data comes after `onopen`.
- The board sends a finished request only for a new query (tab, repository, search, offset, limit) and only after the first live answer (`boardLoader` in `board.ts`). A live update that changes the limit sends no second request on mount.
- A change between the first load and the stream connection shows at the next change. This is accepted.
- `changeStream` in `api.ts` is the plain function of `useChanges`, so that tests can count its reloads.

## Dashboard: a button waits for the result of its action

Date: 2026-11-29. The problem: most actions (approve, request changes, answers, stop, retry, epic and problem actions) send a Temporal signal. The HTTP answer comes before the workflow changes the task. The button became active again, and the page showed no change for some seconds.

- `useAsyncAction({ revision, refresh })`: after a successful action, `run` calls `refresh` and keeps `busy` until the JSON of `revision()` changes, or for `SETTLE_MS` (15 seconds). A failed action does not wait.
- `run(fn, name)` sets `pending`. The pressed button shows a spinner (`isPending(name)`). The other action buttons of the component stay disabled.
- The task page and its panels use the task as the revision. The board uses the list of live tasks.
- An unrelated change of the task (for example a run update) can stop the wait early. This is accepted: the button then is as before.

## GitHub App access

Date: 2026-11-17. Status: decision.

- Each repository selects its GitHub access in `factory.yaml`: `app: <name>` or `tokenEnv: <variable>`. It sets one of the two. A repository in `with` uses the access of the main repository, or sets its own.
- `github.apps` lists the Apps by name: `appIdEnv` and `privateKeyEnv`. The values stay in the variables, as the token values. The key is the PEM file, or the PEM file in base64 on one line.
- The factory makes the JWT of the App itself (RS256, `node:crypto`). It finds the installation of each repository with `GET /repos/{owner}/{repo}/installation` and keeps the ID.
- The factory gets an installation token for one repository: `repositories: [<name>]`. The token can see only this repository, as a fine-grained token of one repository. GitHub gives it for 1 hour.
- The factory keeps the token and gets a new one when less than 10 minutes are left. Reason: a fetch or a push must not start with a token that expires during the transfer.
- The Octokit client and the Git mirror ask for the token before each request. The token stays out of the arguments, the remote address, and the files, as before.
- If GitHub refuses a new token, the factory forgets the installation ID and looks for it again on the next call. A person can remove the repository from the installation.
- The PRs, the comments, and the labels come from `<app>[bot]`. Then the author of the issue can select "Request changes" on the PR. The reaction of the factory to a review is a separate step.
- The App has no webhook. The factory still polls GitHub.
- The App of the factory itself is `ak-ai-factory` of the account `akuchin`, installed on `akuchin/ai-factory`. The variables are `FACTORY_APP_ID` and `FACTORY_APP_KEY`.
- A private App can be installed only on the account that owns it. A repository of an organization needs an App of this organization, or a fine-grained token.
- The page "Repositories" checks an App: the key is valid (`GET /app`), the App is installed on the repository, and the installation has Contents, Issues, and Pull requests (write access when `github.write` is on). The repository row shows `app <name>` or `token <variable>`.
- The event log hides the value of the key variable. It does not hide the App ID: it is not a secret, and a short number in the hidden list would hide parts of the log.
- The database keeps the access of a repository as text in `repositories.auth` (migration `0009`).
- The skill `github-app` (`.agents/skills/github-app/`) tells the steps to make and install an App. Its script saves the App ID and the key without a print and checks the key, the installation, and a token. The skill `repo-token` stays for the repositories with a token.


## PR review triage

Date: 2026-11-17. Status: decision. Stage 3 of the plan "less waiting for a person on small issues". It needs "PR rounds".

The problem: each PR round went to the code, also when a remark needed a new approach, or when a remark was only a question.

Decision: before the work of a PR round, a cheap step `triage` gives each remark one kind. The kinds select the route of the round.

```mermaid
flowchart LR
    review["Request changes"] --> start[startPrRound]
    start -- "factory: spec" --> spec
    start --> triage
    triage -- "a spec remark" --> spec["new spec version, approval rules"]
    triage -- "only no_change" --> reply["replies, no push"]
    triage -- "other" --> code
    spec --> code["code, review, QA"]
    code --> push["push, replies, review request"]
    reply --> wait[pr_ready]
    push --> wait
```

### Kinds and routes

- A remark is a review text that is not empty, or a thread. The kinds:
  - `code`: a small change in the code.
  - `test`: add or change a test.
  - `spec`: the approach is wrong. The spec must change before the code.
  - `no_change`: a question or a remark. An answer is enough.
- The route:
  - One `spec` remark or more: `spec`. The spec step writes a new version (`specMode: 'pr_feedback'`). The rules of `specApproval` apply again: with `questions` and no open questions, the factory approves the version. Then the code step runs with the PR review.
  - All remarks are `no_change`: `reply`. The factory posts the replies of the triage, writes the comment of the round, and requests the review again. It does not push. The task goes back to `pr_ready`.
  - Else: `code`. A fix round in the code, as before the triage.
  - No remark: `code`, as before the triage.
- A remark with no kind in the triage file gets `code`. An unknown kind also becomes `code`. Reason: `code` is the route of the PR rounds before the triage, so a wrong file cannot skip the work.
- An item of the triage file with an ID that is not in the round has no effect. The factory writes one warning with these IDs. Reason: a wrong ID makes the correct remark get `code`, and the person must see why.
- The triage file is necessary. A missing or incorrect `/work/out/triage.json` fails the run, as a missing `findings.json` of the review. "Retry" starts the triage again.
- The `spec` route is not a "Change the spec" of `needs_spec_change`. It does not count in `maxSpecChanges`. The limit of the PR rounds applies.

### Override of the reviewer

- A line `factory: spec` or `factory: code` in the text of a "Request changes" review sets the route. The case of the letters is not important. The line must be the only text on its line.
- With two reviews in one round, `spec` wins. Reason: a new spec version is the safer route.
- `factory: spec`: no triage run. The spec agent reads all remarks.
- `factory: code`: the triage runs, because its kinds help the code step and the QA step. The route is `code`, also for `spec` remarks and when all remarks are `no_change`.
- The factory reads the line, not the agent. Reason: a rule of the factory, not a decision of a model.

### Inputs and outputs

- The triage gets `/work/in/pr-review.json`, the issue, the approved spec, the notes, and the repository. It does not commit. It gets no project secrets (`steps.triage.secrets` is refused, as for the spec).
- It writes `/work/out/triage.json`: `{"reviews": [{id, kind, reason, reply}], "threads": [{id, kind, reason, reply}]}`. `reply` is only for `no_change`.
- A thread reply goes to its thread. A review text has no thread, so its reply goes to the comment of the PR round, under "Answers", after a quote of the review text. Reason: a question in the review text must get a visible answer on the PR, not only a count of the kinds. Added on 2026-11-17 after the first real round, migration `0012` (`pr_reviews.reply`).
- The comment of the PR round starts with the answers and the changes. The facts (the triage counts, the route, the number of thread replies, the task link) come last, after a line.
- After the triage, `pr-review.json` of the spec step and of the code step has `kind` and `reason` for each remark.
- The code step does not get the `code` and `test` remarks as `findings.json`. Reason: `pr-review.json` already has them with the IDs for the replies. One list with kinds is clearer than two lists. `findings.json` stays for the blocking findings of the fix rounds.
- The QA step of each run of the PR round gets `/work/in/pr-tests.json`: the `test` remarks. Each one is a main requirement: with no test, QA writes a blocking finding. So the fix rounds continue until the tests exist.
- A `no_change` thread gets the reply of the triage. A later code run of the round can replace it.

### Pipeline

- `steps.triage` in `pipeline.yaml`, with the same keys as the other steps. The default: model level `light`, 10 minutes, 0.5 USD.
- The triage runs in the state `coding` with the step `triage`. Reason: no new state, label, or board lane.
- A task from before this change has no triage step in its pipeline. The workflow then uses the default triage step.

### Data

- Migration `0011`: `pr_reviews.kind`, `pr_reviews.kind_reason`, `pr_review_comments.kind`, `pr_review_comments.kind_reason`, and the table `pr_rounds` (the route, the override, and the run of the triage).
- The task page shows the kind and the reason of each remark, and the route of each round. The comment of the round on the PR tells the counts of the kinds, the route, the override, and the new spec version.
- The Reports page has the block "Work with no person": the share of the automatic spec approvals and the PR rounds of each task (`tasks.pr_round`), for the tasks that merged in the period. A new spec run after the triage is the rework cause "PR review".
- The approval titles of the cards are in `SPEC_APPROVAL_TITLES` in the shared package. The PR description keeps its own sentences (`APPROVAL_TEXT`).

### Deployment

- The workflow uses the Temporal patch `pr-triage`. A workflow that is in a PR round at the deploy replays its history with no triage step. Its round keeps the route `code`. Reason: the triage and the code step use the same activity `runAgentStep`, so a replay with no patch would give the result of a code run to the triage.
- The workflows in `pr_ready` get the triage at the next review.
- The gate tests do not reach a PR round. The harness does not change.

## Epics

Date: 2026-11-17. Status: implemented on 2026-11-17, stages 1 to 3. The start by the label `factory-epic` was replaced on 2026-11-19 by "Decision: remove the label `factory-epic` and `epicLabel`" below. See "Implementation of the epics".

The problem: a large task needs many PRs in a fixed order. Today a person splits it, creates the issues, and starts each one after the merge of the issues that it needs.

Decision: the split run of a task with the label `factory` starts an epic (until 2026-11-19, the label `factory-epic` started it). A splitter agent writes a plan of stories. The factory runs the stories as usual tasks on one epic branch. At the end, one PR merges the epic branch into the default branch.

```mermaid
flowchart TD
    label["label factory"] --> split["split run: plan v1"]
    split --> review["plan review in the dashboard"]
    review -- "Request changes" --> split
    review -- approve --> branch["create factory/epic-N from the default branch"]
    branch --> wave["start the ready stories"]
    wave --> story["story task: spec (auto), code, review, QA, PR to factory/epic-N"]
    story -- "check passes, review approves" --> merge["factory merges the story PR"]
    merge --> more{"all stories merged?"}
    more -- no --> sync["merge the default branch into factory/epic-N"] --> wave
    more -- yes --> final["PR factory/epic-N to the default branch"]
    final --> person["a person reviews and merges"]
```

### Plan

- The splitter is one more step of `ContainerAgent`, as the spec step. It examines the code. It does not commit. It gets no project secrets.
- It writes `/work/out/plan.md` and `/work/out/plan.json`. `plan.md` starts with "Summary" and has a Mermaid graph of the stories. `plan.json` example:

  ```json
  { "stories": [
      { "key": "db-schema", "title": "...", "body": "...", "acceptance": ["..."],
        "dependsOn": [], "areas": ["apps/factory/src/db"] },
      { "key": "api", "title": "...", "body": "...", "acceptance": ["..."],
        "dependsOn": ["db-schema"], "areas": ["apps/factory/src/http"] }
  ]}
  ```

- The rule in the contract part of the prompt: one story is one PR. After the merge of a story, the epic branch builds and its tests pass.
- The factory checks `plan.json`: unique keys, known keys in `dependsOn`, no cycles. An incorrect file fails the run.
- The plan review uses the spec review: versions, comments on blocks, Diff, approve. A person always approves the plan. Reason: the plan is the only point before the final PR where a person sees the approach.

### Stories

- A story is a task in the database with no GitHub issue. The task keeps `epic_id` and `story_key`. The title and the text come from the plan. Reason: issues for each story add noise to the tracker. The epic page and the story PRs show the work.
- The epic workflow starts the task workflow of a story. It does not use a label and the poller. Workflow ID: `task:<repo>#<epic>/<story_key>`.
- A story starts when all its `dependsOn` stories are merged into the epic branch.
- `maxParallelStories` limits the stories that run at the same time. The default is 3. Reason: all stories share the subscription limits. The default was 2; a runner with 6 slots had free slots while stories waited.
- Two stories with the same area do not run at the same time. Reason: the second PR gets a large merge conflict after the first merge.
- An area is a folder or a file with large changes of the story. The plan prompt tells the splitter not to write a file with a few added lines: a module list (`lib.rs`, `mod.rs`, `index.ts`), a registry, a route table, a configuration file, a shared document. Reason: in epic #34 of `dataz`, each story had `lib.rs` or `contrib.rs` in its areas, so 9 stories ran one at a time. A story PR with a conflict gets a code run that merges the epic branch (`maxConflictRounds`), so small common changes are safe.
- The spec of a story uses `specApproval: auto`. Reason: a person approved the plan and reviews the final PR. If the specs are bad, the setting changes to `questions`.
- The spec agent of a story gets `/work/in/epic.json`: the plan, its `story_key`, the merged stories (title, PR, "Summary" of the spec), and the running stories with their areas.
- The spec of a story starts from the epic branch after the merge of its dependencies. So the spec agent sees the real code, also when the plan text is old.

### Story specs stay in the factory

Date: 2026-11-20. Status: implemented.

The problem: with `epic.storySpecApproval: auto`, no person reads a story spec, but the factory committed each one to the story branch. The final PR of a large epic had many spec files that nobody approved.

Decision: `epic.commitStorySpecs`, default `false`. A person approves the plan, so only the plan goes to the repository. The spec of a story stays in the database and on the task page. The agents get it as `in/spec.md` from the database, so they work as before. With `true`, the factory commits each story spec as before.

- `commitSpec()` of a story with `false` creates the story branch at the tip of the epic branch (or keeps its current tip) and records the approval with this SHA. The spec path is stored as a label only: no file exists at it.
- A story PR (`epic.storyPr: always`) shows the spec version and the link to the task page, with no file link.
- A usual task and the plan of an epic always commit their spec.
- A saved pipeline with no value acts as `true`: `resolvePipeline()` sets it, and `LEGACY_PIPELINE` does not change. Reason: a task from before the setting committed each story spec, and a replay must not change.
- A story branch has no commit before its first code run.

### Spec commit switch

Date: 2026-11-28. Status: implemented. Source: issue #127.

The problem: some teams do not want the spec of a usual task and the plan of an epic in their repository. The spec is already in the factory database and on the task page.

Decision: the pipeline setting `commitSpec`, default `true`. With `false`, the factory commits no spec file and no plan file for any kind of task, also a story with `epic.commitStorySpecs: true`.

- `commitsSpec()` is the one check: it gives `true` for a `null` pipeline; else `commitSpec` and, for a story, `epic.commitStorySpecs`.
- A usual task uses the path of a story: the branch is created at the base tip, with no commit.
- `startEpic()` creates the epic branch at the tip of the default branch, pushes it, and records the tip as the approval SHA.
- The PR shows the spec version and the task page link, with no file link.
- A saved pipeline with no value acts as `true`: `resolvePipeline()` sets it, and `LEGACY_PIPELINE` does not change. Reason: a replay of an old task must not change.

### Epic branch

- The branch is `factory/epic-<issue>`. The factory creates it after the plan approval. With `with` repositories, the branch exists in each repository that a story changes.
- The task has a base branch (`tasks.base_branch`). The preparation, the push, the push conflict check, `finish.sh`, and the PR step use it. A usual task has the default branch.
- `.ai-factory/` comes only from the default branch, also for a story. Reason: a story must not change the commands of the next stories.
- The factory merges a story PR into the epic branch when the check passes and the review agent approves. No person takes part. The task then goes to `merged`.
- Before each new wave, the factory merges the default branch into the epic branch. It does not rebase. Reason: a rebase changes the commits of the merged stories. A merge conflict puts the epic in `blocked`.

### Final PR

- When all stories are merged, the factory opens a PR from the epic branch to the default branch. The PR closes the epic issue. The description has the plan, the graph, and the list of the story PRs with the "Summary" of each spec.
- A person reviews and merges it. A merge commit is recommended: the history keeps the stories, and one revert removes the epic.
- A "Request changes" review of the final PR starts a fix story with the epic branch as base. The triage gives the remarks. After the merge of the fix story, the factory requests the review again.

### Epic states

| State | Label | Meaning |
|---|---|---|
| `planning` | `factory-working` | The splitter writes the plan. |
| `plan_review` | `factory-needs-you` | The plan waits for a person. |
| `running` | `factory-working` | Stories run. |
| `blocked` | `factory-needs-you` | A story is cancelled, or the sync with the default branch has a conflict. |
| `pr_ready` | `factory-pr-ready` | The final PR is open. |
| `merged` | `factory-done` | The final PR is merged. |
| `cancelled` | `factory-done` | A person cancelled the epic. |

- A failed or stopped story stays in its own state, with "Retry" on its task page. The epic stays in `running`, and the epic page shows the story in "Needs you".
- Actions in `blocked`: "Retry story", "Skip" (the dependent stories can start), "Replan" (the splitter gets the plan, the merged stories, and the reason, and writes a new plan version for approval), "Cancel epic".

### Dashboard

- The epic page shows the plan, the graph with the state of each story, the progress (`5/9 merged`), the cost, and the time.
- A story that did not start shows why it waits: `after <keys>` (dependencies that are not merged), `area busy: contrib.rs (table-tab)` (a running story has a common area), or `story limit: 2 running` (`maxParallelStories` or a blocked epic; the text does not say "slot", because a runner also has slots). The graph shows an area wait as a dashed arrow from the running story, with the common areas as the label. The story key has a tooltip with its areas. Reason: the graph had only the dependencies, so a story that waited for an area looked free to start.
- Plan and Timeline views (2026-11-23): the epic section has the tabs "Plan" and "Timeline". The browser keeps the choice in `localStorage`, key `epic.view`. Reason: the Mermaid graph showed only the keys and the titles in large solid blocks. A person could not see the state, the cost, or where the time went.
  - "Plan" is a graph of story cards, not Mermaid. A column is a step: the stories with no dependencies are in step 1, and a story is one step after its latest dependency. A card shows the state icon, the key (a link to the story), the state badge, the title in two lines, the cost, the time from the start of the story to its merge, and the wait reason. The card style shows the state: a ring for a running story, a warning border for a story that needs a person, a dashed border for a story that did not start. The arrows are an SVG layer over the cards. The positions come from the size of the cards in the page. An area wait is a dashed warning arrow with the short common areas as the label. A hover on a card shows its dependencies and the stories that depend on it, and fades the other cards.
  - "Timeline" shows a row for the epic and a row for each story, from `task_state_log`. `TaskDetailDto.history` (the epic) and `EpicStoryDto.history` give the state log of each task. A bar is a state: the green bar is the work of an agent, the striped bar is a wait for a person (`NEEDS_PERSON_STATES`, and `pr_ready` of the epic), the gray bar is the queue. The first `queued` time of a task is not shown: the graph shows the wait for the dependencies. A circle is the merge. A time of 1 hour or more with no work and no queue in all rows is a striped column of a fixed width with its length as the label. Reason: the review of the final PR can take a night, and on a linear axis the stories become thin lines.
  - The line above the timeline shows the wall time of the epic and the time that the epic waited for a person, with its percent.
  - An epic from before migration `0006` has no state log. The timeline then shows a text in place of the rows.
- Task timeline (2026-11-23): the task page of a task or a story has a collapsible section "Timeline" in the main column, above the spec. Reason: a person opens the timeline to see where the time went, and the spec is long. The browser keeps the open state in `localStorage`, key `task.timeline`. It is closed by default. The first row is the state log of the task, as the epic row. Under it is a row for each role that ran (`plan`, `spec`, `code`, `review`, `qa`, `triage`, in this order), with a bar for each run from `startedAt` to `finishedAt` (or now). A failed, interrupted, or cancelled run is red. A role row shows the cost of its runs. The section shows only when the task has more than one run or waited for a person. Reason: a person sees the fix rounds and the waits for a person, which the run list does not show as time. An epic has no section: its "Timeline" tab shows the stories.
  - The time that a run waited for a runner is not shown: `runs.waiting_for` keeps only the current wait, with no time.
  - The epic and the task timeline use one chart component (`TimelineChart.vue`) and one scale with breaks (`timeline.ts`).
- The final PR of an epic still has the Mermaid graph of `planGraph()`. Reason: GitHub renders Mermaid.
- The cards of "Needs you" show each story as a separate card with the mark `epic #N · <key>`. Each card is one action for a person.
- The table of the board groups the stories under the row of their epic. The first cell has a gutter of 20px for the chevron, so the titles of all top rows align. A story is one level deeper, with a tree line, and shows its key and no mark. The stories follow the plan order (the task ID order, because the factory creates the story tasks in plan order).
- The epic row has a button (chevron, `aria-expanded`) that hides and shows its stories. The epic row shows one chip, `epic · 5/9 merged · 2 need you`, on an open and on a closed epic. The counts use all stories of the epic.
- A filter of the table shows the epic row when the epic or one of its stories matches. Under it, only the matching stories show.
- A top row is a usual task or an epic group. The group takes the most urgent state group and the newest `updatedAt` of the epic and its shown stories.
- Default: an epic is open, except an epic in `merged` or `cancelled`. The browser keeps the choice in `localStorage`, key `board.epic.<task ID>`.
- On page load, an epic with a story that needs a person is open, also when the stored choice is `closed`. This does not change the stored value. A click in the page session decides after that.

### Stages

1. The label, the splitter, the plan review, the epic branch, one story at a time, the automatic merge, `epic.json`, the final PR.
2. Parallel stories with areas, `blocked` and its actions, the graph on the epic page, the fix story after the review of the final PR.
3. Replan, a rebase round for a story PR with a conflict, an integration agent for the sync conflicts.

### Implementation of the epics

Date: 2026-11-17.

- An epic and a story are rows in `tasks` (migration `0014`). `kind` is `task`, `epic`, or `story`. A story has the issue number of its epic, `epic_id`, `story_key`, the story of the plan (`story`), and `base_branch`. The unique key is `(repo, issue_number, story_key)`. Reason: the runs, the logs, the spec review, Stop, Retry, and Cancel work for the stories and the epics with no new code.
- The plan is a spec version of the epic. The step `plan` (role `plan`) writes `/work/out/plan.md` and `/work/out/plan.json`. `spec_versions.plan` keeps the stories. The spec review of the dashboard works for the plan. `specApproval` does not apply to the plan: a person always approves it.
- The container agent refuses a run with no correct `plan.json` (`planProblems()` in `packages/shared/src/epic.ts`). The run fails, and "Retry" starts it again.
- `epicWorkflow` in `apps/factory/src/temporal/workflow/epic.ts` starts each story as a child workflow of `taskWorkflow` with `story: true`. The parent close policy is `ABANDON`. A cancel of the epic sends `cancel` to each running story. The child result tells the epic about the merge. The poller does not start the stories.
- `readyStories()` selects the next stories: all dependencies are merged or skipped, no common area with a running story, and not more than `maxParallelStories`.
- The workflow ID of a story is `task:<repo>#<issue>/<key>`. The branch of a story is `factory/<issue>-<key>`, not `factory/epic-<issue>/<key>`: Git cannot keep a branch and a folder with the same name.
- The container sees the epic branch as `origin/<base>`, in the place of the default branch. So `setup.sh`, `finish.sh`, and the prompts need no change for a story. The bundle of a story also has the default branch (`FACTORY_MAIN`): a sync story merges it.
- After the approval of the plan, the activity `startEpic` commits the plan file (`docs/specs/<issue>-epic-<slug>.md`) to the epic branch, pushes the epic branch in the main repository and in each `with` repository, and creates the story rows.
- The factory merges a story PR with a squash merge. Reason: the epic branch gets one commit for each story, and the final PR is easier to review.
- If GitHub cannot merge a story PR, the next code run of the story gets an instruction: merge the epic branch and resolve the conflicts. This is the rebase round of stage 3. `epic.maxConflictRounds` limits it.
- The sync before each wave uses the merge API of GitHub (`POST /repos/{owner}/{repo}/merges`). A conflict puts the epic in `epic_blocked`. "Retry sync": a person fixed the conflict by hand. "Resolve by agent": a sync story (`sync-<n>`) merges the default branch into its branch from the epic branch, and its PR goes to the epic branch.
- "Replan" runs the plan step with the mode `replan`. The reason of the person is `/work/in/instruction.md`, and `/work/in/epic.json` has the state of each story. After the approval, `startEpic` updates the stories that did not start, adds the new stories, and removes the stories that did not start and are not in the new plan.
- A "Request changes" review of the final PR starts a PR round of the epic. `startPrRound` saves the review, and `createFixStory` makes the story `fix-<round>` with the remarks as its text. After its merge, the factory updates the final PR, comments on it, and requests the review again.
- A story sets no label and writes no comment on the epic issue. The epic page shows the stories. The Reports page does not count the stories: the epic is the unit of the lead time.
- The GitHub client can send two more write requests: `PUT .../pulls/{pull_number}/merge` and `POST .../merges`.
- With the simulated agent, an epic works with no repository: the merges, the sync, and the final PR are simulated. With a real agent, an epic needs `github.write: true`.

### Less noise on GitHub, and the automatic split

Date: 2026-11-18. Status: implemented.

The problem: each story PR sends a notification to each watcher of the repository, starts CI, and leaves a branch. No person reads a story PR: the agents review it and the factory merges it. A person reviews the final PR.

Decision: `epic.storyPr`, default `on_problem`.

- A story with no open blocking findings gets no PR. The factory makes one squash commit from the story branch of the mirror on top of the epic branch (`git merge-tree --write-tree`, Git 2.38 or later) and pushes the epic branch with a lease. The story branch does not go to GitHub. `tasks.merged_sha` keeps the commit (migration `0015`).
- A merge conflict starts the conflict round of the story, as with a PR.
- A story with open blocking findings after the round limit gets a PR to the epic branch and waits for a person, as a draft task.
- The final PR lists each story with a link to its task page and its commit or PR.
- `always` keeps a PR for each story.
- After the merge of the final PR, the factory deletes the epic branch and the story branches that it pushed. The GitHub client can send `DELETE .../git/refs/{ref}`, only for a branch that starts with `factory/`.

Decision: `epic.autoSplit`, default `true` (changed from `false` on 2026-11-18).

- The problem: a person must know the size of the task before the work starts.
- With `true`, a task with the label `factory` first runs the step `plan` in the mode `split`. The prompt tells the agent to write one story when one PR is enough.
- One story: the factory does not save the plan, and the task continues as usual with its spec step.
- More stories: the task becomes an epic (`tasks.kind`), and the same workflow continues with the epic steps (`runEpic`). The plan of the split run is the first plan version for the review.
- Cost: one more plan run for each task.
- Reason for the default `true`: with `false`, the label `factory` never makes an epic, and a person must know the size of the task before the work starts. That is the problem that the split solves. A repository that does not want the extra plan run sets `epic.autoSplit: false`.

Decision: remove the label `factory-epic` and `epicLabel` (2026-11-19).

- Reasons: a person must know the size of the task to select the label; the split run decides it; one less GitHub request for each repository on each poll; one rule less for an issue with two labels.
- The poller reads only the label `factory`. Each new issue is a task. An epic comes only from the split run.
- An old `factory.yaml` with `epicLabel` fails at the start with a clear error.
- Running epics continue: `epicWorkflow` stays registered. An epic that has only the old label gets `label_present = false`. The operator adds the label `factory`. There is no data migration.

### Story size for an agent

Date: 2026-11-20. Status: implemented.

The problem: the plan prompt used a rule for a person: "one PR that a person can review in less than one hour". An agent writes the story, and a person reviews only the final PR of the epic. The rule gave many small stories. Each story has its own spec, code, review, and QA runs, a merge into the epic branch, and often a conflict round. Many stories made an epic slower and gave more merge conflicts.

Decision: the plan prompt uses a rule for an agent.

- A story is the largest part of the work that one agent can do and check in one code run. The plan has the smallest number of stories.
- A new story is necessary only when one code run cannot do the work, when the parts can run at the same time and do not touch the same files, or when a part has a high risk and must be checked first.
- The agent merges two stories when the second depends on the first and nothing else depends on the first, when they change the same files, or when one of them is small.
- The split check writes one story when one code run can do and check the work. The size of the diff alone is not a reason to split.
- The rule "prefer vertical slices" is removed: it made the agent add more small stories.
- The rules are in the default role text (`prompts/role/plan.md`) and in the contract (`prompts/contract/plan.md`). A project with its own role text keeps the rule of the contract for the split check.

### Conflict of the final PR with the default branch

Date: 2026-11-18. Status: implemented.

The problem: in `dataz` PR #37, a person asked "resolve conflicts" on the final PR. The fix story merged `master` and resolved the conflicts. The factory then made one squash commit with one parent on the epic branch. The epic branch lost the history of `master`, and GitHub showed the same conflict again.

Decision:

- If a story branch merged commits of the default branch that the epic branch does not have, the squash commit keeps the last such commit as its second parent (`GitMirror.keptParent()`). With `epic.storyPr: always`, the factory merges such a story PR with the method `merge`, not `squash`.
- When all stories are merged, the factory syncs the epic branch with the default branch before it opens the final PR. A conflict puts the epic in `epic_blocked`, with "Retry sync" and "Resolve by agent", as the sync before a wave.
- Each PR round of the final PR syncs the epic branch first. If the sync has a conflict, the fix story gets an instruction to merge `origin/<default>` and resolve each conflict.
- The workflow always runs this sync (the patch `epic-final-sync` is removed, 2026-11-28).

## Configuration defaults and layers

Date: 2026-11-19. Status: decision.

The default values were in the code: `.default()` in the schema of `factory.yaml`, `defaultPipeline()`, and the constants `DEFAULT_*`. A person could not see them in one place, and `factory.yaml` could not change the pipeline of all repositories.

- The file `apps/factory/factory.defaults.yaml` has all default values of `factory.yaml`, with comments. It is in Git and in the image. It works as `values.yaml` of a Helm chart.
- The factory reads `factory.defaults.yaml`, then `factory.yaml` over it. The merge rules: an object merges key by key. A list, a text, a number, and `null` replace the value below. The code in `apps/factory/src/merge.ts` does the merge.
- A value that `factory.yaml` must set is `null` in `factory.defaults.yaml`, for example `publicUrl` and `gitAuthor`. The error tells "set this value in factory.yaml". `repositories` is an empty list, and the error tells "add at least one repository".
- The schema of `factory.yaml` in `apps/factory/src/config.ts` has no `.default()`. It only validates the merged values.
- The section `defaults` gives the values of each item of a list or a map: `defaults.repository`, `defaults.environment`, `defaults.runner`, and `defaults.power` (for a runner that has `power`). A merge of lists cannot do this. `factory.yaml` can change `defaults` too, for example the label of all repositories.
- The section `pipeline` has the same keys as `.ai-factory/pipeline.yaml`, with no `version`. The schema is `PipelineLayer` in `apps/factory/src/pipeline/schema.ts`.
- A repository in `factory.yaml` can have its own `pipeline`. Reason: the owner of the factory can change the pipeline of one repository with no commit in that repository.
- The order of the pipeline layers, from low to high: `pipeline` of `factory.defaults.yaml`, `pipeline` of `factory.yaml`, `pipeline` of the repository in `factory.yaml`, `.ai-factory/pipeline.yaml`. The merge rules are the same.
- The agent of a step: the step in a higher layer, then `agent` of the repository, then the step in `pipeline` of the factory, then `agent` of the factory. `agent` of the repository is a layer between the factory and the repository.
- A layer can set `check.maxSeconds` with no `run`. Then a higher layer that sets only `run` gets this time limit. In `.ai-factory/pipeline.yaml`, `check` and `prepare` must have `run`.
- After the merge, the schema `MergedPipeline` must find each key. A test checks that `factory.defaults.yaml` alone gives a full pipeline.
- The task keeps the merged pipeline in the database and in the Temporal history. A change of `factory.yaml` does not change a task that runs.
- Exception (2026-11-27): "Retry" reads `check` and `prepare` again. After the retry signal, `waitRetry()` runs the activity `refreshScripts`. It builds the pipeline of the default branch again and writes only `check` and `prepare` into `tasks.pipeline`. The activities take the text of the check from `tasks.pipeline` (`storedCheck()`), as they already did for `prepare`. The pipeline in the workflow decides only whether a check runs. Reason: a task that failed on a wrong project check could not get the fixed script, and only a new task helped. The other settings stay, because a change of a limit or of a step in a running task is not expected. The Temporal patch `retry-scripts` guards the activity. An error of the refresh keeps the task in `failed` with the error.
- `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts` keeps the values for a task with a saved pipeline from before a setting, for example a task with no `maxPrRounds`. The workflow cannot read the configuration, because a replay must give the same result. Do not change these values. The dashboard uses them for the same tasks.
- `resolvePipeline()` and `resolveStep()` in `packages/shared/src/pipeline.ts` are the only code that reads `LEGACY_PIPELINE` for the workflow and the agent step. The workflow calls `resolvePipeline()` one time, in `loadTaskPipeline()`, and uses `ResolvedPipeline` after that. The activity `loadPipeline` and the stored data do not change, so a replay gives the same result and no `patched()` is necessary. `runAgentStep` calls `resolveStep()` because a retry of an old activity reads its old input with no `model`. A missing `epic.autoSplit` becomes `false`, not the `true` of `LEGACY_PIPELINE`: the workflow did not split such a task before. The dashboard keeps its own fallbacks.
- `factory.example.yaml` is removed. `factory.defaults.yaml` has the examples of the settings with no default value as comments (`authProviders`, `secrets`, `environments`, `repositories`, `runners`, `github.apps`). A test reads these comments and loads them as a configuration, so the examples cannot become wrong. The README shows a minimal `factory.yaml`.
- The constants of the code that are not settings stay in the code. Examples: the heartbeat interval, the activity timeouts and retries, the text limits of the log, the session length, the start timeout of a runner, and the limits of the schema (for example `maxFixRounds` 10 or less).

### Pipeline limits and time units

Date: 2026-11-19. Status: decision.

- `pipelineLimits` in `factory.yaml` gives the highest values of the merged pipeline of each repository: the round limits, the time limits of the scripts, the time and cost limits of each step, and two settings of an epic. Reason: a project can set any value up to the limits of the schema, for example a code step of 24 hours and 1000 USD. The owner of the factory pays for the runs.
- The keys have the same paths as in the pipeline. One function (`overLimits()` in `apps/factory/src/pipeline/schema.ts`) compares the two objects by path, so a new limit needs only a new key in the schema.
- A value above its limit is an error, not a lower value. Reason: a silent change makes a run that the project did not expect. The error names each key, its value, and its limit.
- The factory checks the layers of `factory.yaml` at the start. It checks `.ai-factory/pipeline.yaml` when it loads the pipeline of a task and on the "Repositories" page.
- The default of each limit is `null`: only the limits of the schema. The installation does not change.
- A repository in `factory.yaml` can have its own `pipelineLimits`. It merges over the limits of the factory.
- The time limits of the pipeline are in minutes: `steps.<step>.maxMinutes`, `check.maxMinutes`, `prepare.maxMinutes`, and `questionTimeoutMinutes`. Before this decision, `check` and `prepare` used `maxSeconds`.
- `.ai-factory/pipeline.yaml` can still use `check.maxSeconds` and `prepare.maxSeconds`. Reason: the files in `.ai-factory/` belong to the people of each repository, so they change later than the factory. A file with both keys is not correct. The layers in `factory.yaml` accept only `maxMinutes`.
- The saved pipeline of a task keeps `maxSeconds`, so the old tasks replay with no change.
- The settings of the factory itself keep their units, for example `pollIntervalSeconds` and `power.idleMinutes`. The unit is in the name of each key.
- The defaults are 40 minutes for `check` and 15 minutes for `prepare` (2026-11-19). Before, they were 15 and 10 minutes. Reason: the longest check of a target repository was 40 minutes (`akuchin/dataz`, `akuchin/kknow`). With the higher defaults, the repositories removed their own time limits.

## Factory host on Hetzner Cloud

Date: 2026-11-19. Status: decision.

- The factory, PostgreSQL, Temporal, and the Temporal UI move from the Mac of the author to one Hetzner Cloud server. The runners stay on Azure VMs.
- The server type is CX23 (2 vCPU, 4 GB) or CX33 (4 vCPU, 8 GB), with Ubuntu 24.04. Reason: the agents do not run on this host. In idle mode, the services use approximately 1.5 to 2 GB.
- `infra/hetzner-factory/cloud-init.yaml` prepares the server: the user `factory`, Docker with Compose, a swap file of 4 GB, `fail2ban`, and `unattended-upgrades`. A person makes the server in the Hetzner Console. No Terraform: there is only one server, and the server does not change.
- The server has no clone of the repository. It has only `compose.yaml`, `compose.override.yaml`, `factory.yaml`, `.env`, and `infra/migrate_data.sh`. The factory image comes from GHCR (see "Factory image in the registry").
- The swap file is for the peaks on CX23, for example `pg_dumpall` or many open workflows.
- The server has no Azure managed identity. The factory logs in to Azure with the federated credential (see "Runners on demand"). The code does not change.
- The runners accept SSH only from the IPv4 address of the server (`ssh_allowed_cidrs`).
- The Hetzner Firewall allows only inbound TCP 22. The dashboard and the Temporal UI stay on `127.0.0.1`. A person opens them through an SSH tunnel.
- The variables are in `.env` next to `compose.yaml`, with the permissions 600. Reason: the server has no mise.

### Factory image in the registry

- The workflow `Factory image` builds the image of the factory from `Dockerfile` and pushes it to `ghcr.io/akuchin/ai-factory/factory` with the tags `latest` and `sha-<commit>`.
- It starts after a green run of `CI` for a push to `master` (`workflow_run`). Reason: an image with failed tests must not get the tag `latest`.
- Only `linux/amd64`. Reason: the server is x86_64. A Mac builds the image from the source with `pnpm run up`.
- The package is private, as the repository. The server logs in to GHCR with a classic token with only `read:packages`. GHCR does not accept a fine-grained token.
- In `compose.yaml`, the service `factory` has `image` (`FACTORY_IMAGE`, default `ghcr.io/akuchin/ai-factory/factory:latest`) and `build: .`. `pnpm run up` builds. A host with no source runs `docker compose pull` and `docker compose up -d --wait`. Compose pulls a missing image and does not build it.
- A host can deploy a new image itself with a script in `infra/`.
- The scripts and the files of PostgreSQL and Temporal are inline in `configs` of `compose.yaml`, not in `infra/temporal` and `infra/postgres`. Reason: a host needs only one file. Compose replaces variables in the content, so `$$` in a script is one `$`.
- `POSTGRES_DB: factory` replaces `init.sql`. Temporal makes its two databases in `temporal-setup`.

### Local test factory next to the server

Date: 2026-11-19.

- A local factory does not use the databases of the server. Reason: its Temporal worker takes the workflows from the same task queue, and two factories run the same tasks.
- The local factory has its own volumes, the simulated agent and runner, `github.write: false`, and the label `factory-dev`. The label keeps it away from the issues of the server.
- The SSH tunnel to the server uses the local ports 18080 and 18233. The local factory keeps 8080 and 8233.
- `pnpm tunnel:up`, `tunnel:down`, and `tunnel:status` (`infra/ssh_tunnel.sh`) run the tunnel in the background. `TUNNEL_SSH_HOST` is required. `TUNNEL_DASHBOARD_PORT` and `TUNNEL_TEMPORAL_PORT` change the local ports. The script controls `ssh` through a control socket, because `ssh -f` forks and its PID is not known.
- `infra/caddy_https.sh` reads `CADDY_HTTPS_HOST` and `CADDY_HTTPS_TARGET`. With them, Caddy sends the `https://` host of the server to the tunnel, and the local `factory.yaml` can have another `publicUrl`.

### Seed command for simulation issues

Date: 2026-11-19.

- `apps/factory/sim-scenarios.yaml` is the catalog of the test cases of the simulated agent. A zod schema checks it. A test checks that each `sim` block gives the expected script in `parseSimScript()`.
- `pnpm sim:seed --repo <owner/repo> [--label <label>] [--dry-run] [scenario...]` (`apps/factory/scripts/sim-seed.ts`) makes one issue for each scenario.
- The title is `sim: <title>`. The body is the description, an empty line, and a fenced `sim` block. The space after `sim:` keeps the title away from the old marker pattern.
- The default label is `factory-dev`, the label of the local test factory. It is a constant of the script, not a factory setting. The command does not make the label.
- The command runs `gh issue create` with the account of the person. Reason: the factory token has no write use for issues, and a developer command must not need the factory config. The command does not read the factory token.

### Domain module

Date: 2026-11-19.

- The business types (`Task`, `IssueRef`, `FollowedPr`, the PR review and triage types, `IssueSnapshot`) and the branch functions are in `apps/factory/src/domain/`. Reason: the GitHub client, the agents, and the HTTP code imported the database file only for types.
- `domain/` imports only `@ai-factory/shared` and its own files. There is no index file. `db/store.ts`, `agent/types.ts`, and `temporal/deps.ts` do not export these names again.
- The types that only the database code makes (`NewRun`, `StoredComment`, the row types) stay in `db/`. `FactTask` and `StateLogRow` moved to `domain/report-facts.ts` (see "Layers of the factory code"), because `reports/` must not import `db/`.
- `test/domain-imports.test.ts` reads the import lines and checks these rules.
- The move changes no type, no field, and no function body.

### Step types by role

Date: 2026-11-19.

- Each role group has its own step input type and step result type (`SpecStepResult`, `PlanStepResult`, `CodeStepResult`, `TriageStepResult`, `CheckStepResult`). The compiler rejects a read of a field that the role does not set.
- No role field is stored. The stored JSON and the Temporal history do not change. The workflow knows the role from the step that it starts, and the typed run functions (`runSpec`, `runPlan`, `runCode`, `runTriage`) use one type assertion each.
- The role fields stay optional in the stored types. The fallback values (0, 0, `null`, 1, `false`, `'code'`) are in the readers of `temporal/step-roles.ts`, in one place. The workflow reads plain values.

### Replay test with recorded histories

Date: 2026-11-20.

- The histories of the replay scenarios are files in the repository: `apps/factory/test/histories/<scenario>.<commit>.json`. The file name has the scenario and the short Git commit.
- The old files stay. A new record never deletes or changes a file of another commit. Reason: a task that started on old code must still replay on new code.
- Exception (2026-11-28): the histories of the removed patches are removed, and the histories that do not replay after it are recorded again. Reason: no `taskWorkflow` or `epicWorkflow` runs at the deploy. Deploy condition: no running `taskWorkflow` or `epicWorkflow`.
- `apps/factory/test/replay.test.ts` replays each file on the current workflow code, and the normal test command runs it. Each change of the workflow code must pass it.
- A person records after the commit of a workflow change that adds a `patched()`, and for a new scenario.
- A scenario can name the patches that its history must contain (`patches`). The record script refuses a history with no marker of such a patch. Reason: a change of a scenario or of the default fake activities can move the task off the patched path with no visible error.

### Route modules

Date: 2026-11-20.

- The HTTP routes are in `apps/factory/src/http/routes/`: `tasks.ts`, `spec.ts`, `comments.ts`, `epic.ts`, `runs.ts`, `reports.ts`, and `runners.ts`. Each module exports `register(app, ctx)`. The settings routes stay in `http/settings.ts`.
- `RouteContext` (`routes/context.ts`) holds the shared parts: `store`, `holder`, `translator`, `oidc`, `changes`, `recheckRepositories`, `withTask`, `badBody`, `authorOf`, `approvalOf`, `sameUser`, and `visible`. Each `register` declares its parameter as `Pick<RouteContext, ...>` with only the fields that the module uses. `http/server.ts` builds one context object for all modules. No route uses `temporal`, so it is not a field.
- `http/server.ts` keeps Fastify, the login hooks, `withTask`, `/api/health`, `/api/config`, and the calls of `register`. `ChangeHub` is in `http/change-hub.ts` and `sse()` is in `http/sse.ts`. `server.ts` exports `ChangeHub`, `ChangeSource`, and `ListenClient` again.
- A module is a plain function, not a Fastify plugin. A plugin makes a new encapsulation context. A plain call keeps the routes in the root context, so the login hooks and the error handler apply as before.
- The route `POST /api/tasks/:id/problem/resolve` is in `tasks.ts`: there is no module for problems.
- The move changes no URL, body, reply, status code, or signal call.

### TaskCommands

Date: 2026-11-20.

- The rules of the eight task actions (stop, retry, cancel, approve, answer, request changes, epic action, and problem decision) are in `apps/factory/src/commands/task-commands.ts`. Only this module sends Temporal signals from the HTTP layer.
- A method returns `{ ok: true, ... }` or `{ ok: false, kind: 'conflict' | 'bad_input', error }`. The helper `sendResult` in `routes/context.ts` changes `conflict` to 409 and `bad_input` to 400.
- The routes keep the zod parse of the body and the `badBody` reply. The module depends on `Pick<Store, ...>` and a narrow signal client, so a test needs no Fastify and no database.
- Some actions check the state before the body parse. The module exports `precheck(action, task)` for these actions, and the route calls it first. Each method also checks the state, so a direct call is safe.
- The workflow signal handlers still check the state again, because a signal can arrive after the state changed. The checks in the module give a fast and clear reply.
- `RouteContext` has the new field `commands`. The deps of `createServer` do not change.
- The change gives no visible change of URL, body, reply, status code, or error text.

### Sync with the base branch before each push

Date: 2026-11-20. The rules are in "Sync with the base branch" in `docs/PIPELINE.md`. This is part A of epic #58.

- A usual task merges `origin/<base>` into its task branch before each push, with `git merge-tree --write-tree` and `git commit-tree` in the mirror (`GitMirror.planSync()` and `GitMirror.moveBranch()`). The merge commit has the old task tip as the first parent and the base tip as the second parent. The ref moves with a compare-and-swap on the old tip.
- A clean merge needs no agent run. The factory runs `pipeline.check` on the merge commit in a check-only run: the agent of the code step runs the setup and the prepare script with its optional method `prepareForCheck(input, ctx)` (the prepare script gets `FACTORY_STEP=sync`), and the factory runs the check as after a code run. The method starts no agent process and runs no `finish.sh`. An agent without the method gets `run()` with the same input. Reason: the agents of the gate tests implement `Agent` and cannot change, and a hidden flag in the input switched the mode of `run()`.
- The sync runs in the inner loop of `taskWorkflow()` when review and QA have no blocking finding. So it runs for the first PR and for each PR round. A failed check is a fix round as a failed check after a code run, with `maxFixRounds`.
- One pass: `planSync()` makes the merge commit of each repository and moves no ref. A conflict in one repository moves no ref, so the PRs of the task stay consistent. With no conflict, each ref moves with `update-ref <ref> <new> <old>` (`moveBranch()`). A failed compare-and-swap fails the attempt, and the activity retry starts again. `merge-tree` runs one time for each repository.
- One fetch: the sync activity fetches the base one time for each repository. It gives the base SHAs to the check-only run, and the workflow gives them to `openPullRequest`, which does not fetch the base again. With no sync result (a story, a draft at the round limit), the push fetches the base.
- A conflict gives a conflict round, not a push. The next code run gets the merge instruction with the sync note. Then the factory findings, review, QA, and the sync run again. Thus a PR that the factory opens or updates has no conflict with the base branch at the time of the push. The agent merges, not the factory, because only the agent can resolve a conflict.
- `maxConflictRounds` (top level, default 2 in `factory.defaults.yaml`) limits the conflict rounds. The counter is local to the inner loop of `taskWorkflow()`, so it starts again at each push cycle. A conflict round does not increment `rt.round`: a conflict is not a defect of the code, so it must not use the fix rounds. At the limit the task goes to `failed` (step `sync`), and **Retry** gives one more conflict round, as for a story.
- A task from before the setting has no value. `resolvePipeline()` then uses `LEGACY_PIPELINE.epic.maxConflictRounds` (2), so `LEGACY_PIPELINE` does not change.
- One function `mergeBaseText()` (used in `temporal/workflow/task.ts`) gives the merge instruction for a usual task and for a story of an epic. The story keeps `epic.maxConflictRounds` and its own counter.
- The workflow keeps `checkedTips` (Update 2026-11-28): for each repository with a task branch, the last tip on which `pipeline.check` passed. The sync does not read a commit message. A branch that has the base and a tip equal to the checked tip gives `up_to_date` with no check. A branch that has the base and another tip (a retry after `update-ref`, a merge of a person, a code run with no check) runs the check. A branch with no base gets the merge, then the check. With no `pipeline.check`, a branch with the base gives `up_to_date`, and a new merge gives `merged` with no check.
- `CodeStepResult.tips` has the mirror tips after `importBranches()`. After a code run with a passed check, the workflow sets `checkedTips` to them. `SyncTaskResult.tips` has the tips after the sync. After a passed check-only run, the workflow sets `checkedTips` to them. A failed check or no check changes nothing. A retry of the sync activity after the ref moved gives a tip that is not checked, so the check runs. A fix round with no commit (for example, a fix that only makes `/work/out/evidence.md`) checks the same tip, so the next sync gives `up_to_date`. Reason: a rule about the message and the parents of the tip needed a guess about "my merge commit".
- A PR round with the conflict mark, a clean merge, and the route `reply` runs the check-only run one time. A passed check sets `checkedTips`, and the push follows with no second check. A failed check gives a fix round with the findings of that run (round 1, `pushReplies`), with no second check-only run before it.
- `syncActivity()` has the timeout prepare limit + check limit + 600 seconds. The sync runs no agent, so it does not use `step.maxSeconds`.
- The check gets `FACTORY_STEP` (`code` or `sync`), as the prepare script. A project check can then skip a gate that needs the outputs of an agent run.
- A story (`input.story`) and the epic workflow have no sync of this kind. This is replaced by "One sync for a task, a story, and an epic" below.
- The patches `task-push-sync`, `task-push-conflict`, `pr-conflict-round`, `pr-round-sync`, `empty-conflict-round`, and `epic-final-sync` are removed (2026-11-28). See the exception in "Replay test with recorded histories".

### Update branch of a person

Date: 2026-11-28. The rules are in "Sync with the base branch" in `docs/PIPELINE.md`.

- A person can click "Update branch" on GitHub. This adds merge commits of `origin/<base>` to the remote task branch. The factory takes them and does not refuse the push.
- Rule (sync and push): let `pushed` be `pushedSha` of the repository and `remote` the remote tip. The remote commits are taken when `pushed` is an ancestor of `remote`, and each commit in `pushed..remote` that is not in the base branch is a merge commit whose second parent is an ancestor of `origin/<base>`. Other commits of a person stop the task as before.
- The sync fetches the remote task branch before the merge (`GitMirror.takeRemoteMerges()`). If the mirror tip is `pushed`, the mirror ref moves to `remote` (compare-and-swap). If the mirror tip has new commits over `pushed`, the mirror makes a merge commit of `remote` into the task branch. A conflict is a sync conflict with the usual conflict round. The tip is then not a checked tip, so the check runs.
- `preparePush()` uses the same rule before the lease check, for a push with no sync before it. When `remote` is an ancestor of the local tip, the lease is `remote` and the push has no conflict. The push contains the merge of the person.

### PR conflict mark

Date: 2026-11-20.

- On each poll, the poller reads `mergeable`, `mergeable_state`, and `base.ref` from `pulls.get` for the PR of the main repository of a task in `pr_ready`. No new API call: the poller already reads the PR.
- The rule is `nextConflictBase()` in `apps/factory/src/poller.ts`: `dirty` gives the mark `base.ref`. `mergeable: null` or the state `unknown` keeps the last mark, because GitHub calculates the value in the background and the badge must not flicker. Another state removes the mark.
- One column `tasks.pr_conflict_base` (migration `0021_pr_conflict.sql`) holds the mark and the base name. `null` means no conflict. The badge needs the name, and a usual task has `base_branch` null, so the poller saves `base.ref` from GitHub.
- The poller writes only when the mark changes (`setPrConflict`). A failed write is logged and does not stop the review check of the same PR. A merge (`setPrEnd` with `mergedAt`) clears the mark.
- The poller sends no Temporal signal for the mark in this story. `PrEvent` does not change. The decision "Conflict round of a waiting PR" adds a signal.
- Only the PR of the main repository gets a mark. The PRs of the `with` repositories do not.
- `toTaskDto()` sends the mark only in `pr_ready`, so an old mark never shows on a task in another state. The board card and the task page show "Conflict with <base>".
- The simulated PR uses the key `merge` (`clean` or `dirty`) of the `sim` script and the marker `sim:conflict`. The base is `tasks.base_branch`, or `main` when it is null: the poller does not read the default branch.

### Conflict round of a waiting PR

Date: 2026-11-20. The rules are in "Sync with the base branch" in `docs/PIPELINE.md`. This extends the decision "PR conflict mark".

- The top-level setting `prConflict` has two values. `button` (the default in `factory.defaults.yaml`): a person clicks **Resolve conflicts** on the task page. `auto`: the factory starts the round when the poller sees the conflict. Many teams want to see a conflict before the factory changes the PR, so `button` is the default.
- A task from before the setting has no value. The workflow and the dashboard treat each value other than `auto` as `button`, so `LEGACY_PIPELINE` and `resolvePipeline()` do not change. `prConflict` is not a limit, so it is not in `pipelineLimits`.
- The poller sends `resolveConflict` with `source: 'poller'` for each new mark, and one time for each task after a start of the poller. The workflow decides with the resolved pipeline of the task, because the poller does not have the pipeline. In the `button` mode the workflow drops the poller request.
- The signal is recorded only in `pr_ready`. In `followPr()` a PR event (merge, close, review) wins over a conflict request.
- The round starts with the sync, not with a code run: a clean merge needs no agent. It reuses the inner loop of `taskWorkflow()`, so a conflict gives the usual conflict round (`maxConflictRounds`) and a failed check gives the usual fix round (`maxFixRounds`). It has no spec step and no triage. It is not a PR round: `rt.prRound` does not change and `maxPrRounds` does not apply.
- When the first sync of the round finds no new commits, the factory does not push and writes no comment.
- After the push, the activity `finishConflictRound` writes one PR comment for each pushed repository with the base commit and the files that had conflicts, and clears `tasks.pr_conflict_base`. The clear lets the poller see the next conflict as a new mark. If GitHub still reports a conflict, the next poll sets the mark again. A failed comment is logged and does not fail the task.
- `SyncTaskResult.repos` gives the base SHA and the conflict files of each repository. The activity reads the base SHA, so the workflow stays deterministic.
- A story of an epic and the epic workflow do not get the round.

### Route of a conflict review

Date: 2026-11-20. The rules are in "PR rounds" and "Triage of the PR review" in `docs/PIPELINE.md`. This extends the decision "Conflict round of a waiting PR".

- A "Request changes" review of a PR with the conflict mark starts a usual PR round. After `startPrRound()` and before the triage, the workflow runs the sync with the base branch. The triage then knows the result of the merge and of the check, so a remark "resolve the conflicts" never goes to the spec step.
- `startPrRound()` returns `conflictMark`. The workflow reads the mark only from this result, because a workflow cannot read the database.
- The activity `savePrRoundSync` saves the result in the column `pr_rounds.sync` (`jsonb`). `pr-review.json` gets it as `sync`. `up_to_date` becomes `no_new_commits`, because the triage must not read it as "the PR is up to date with the review".
- The rule for `sync` is in the fixed triage text (`prompts/contract/triage.md`), not in the role text. Reason: a project can replace the role text, and then the rule would be lost.
- A conflict: the first code run of the round gets the merge instruction of a conflict round. The sync conflict before the triage does not count against `maxConflictRounds`. The round counts once against `maxPrRounds`.
- A clean merge with the route `reply`: the round continues as the conflict round of a waiting PR (the sync first, no code run before it), and the push of the PR round posts the replies. Reason: with no push, the merge commit stays in the mirror and GitHub still shows the conflict. The round writes no comment of a conflict round, because the comment of the PR round covers it. The poller clears the mark when GitHub reports no conflict.
- A story of an epic has no such sync.

### Conflict round rule in the code contract

Date: 2026-11-20. The rules are in "Sync with the base branch" in `docs/PIPELINE.md`.

The problem: in `dataz` epic #39, a story failed after 4 conflict rounds. The project rules (`extraInstructions` of the code step) told the agent "merge origin/master before each commit". The merge instruction of the factory said only "git merge origin/<base> (the base is in the prompt)". In each round the agent merged `origin/master`, got "Already up to date", and made no commit. Review and QA ran in each round, and the merge into the epic branch found the same conflict again.

- The code input has the flag `mergeBase` in a conflict round. The prompt variable `isMergeRound` shows the conflict round rule in `prompts/contract/code.md`. The rule names the base branch: `git merge origin/{{defaultBranch}}`. For a story it is the epic branch. Reason: a rule with the branch name is clear, and the contract is a fixed part of the prompt that a project cannot replace.
- The rule tells that it has priority over the project rules. The project rules come last in the prompt, so the agent must know which rule wins.
- `/work/in/instruction.md` keeps only the reason of the round (the sync note or the merge conflict of the story) and what behavior to keep.
- Each code contract has a general rule: merge only `origin/<base>`, and do not merge another branch, also when a project rule tells you to, unless the issue or the spec asks for it. A sync story of an epic merges the default branch because its spec asks for it.
- `CodeStepResult.noCommits`: the run kept its work and has no new commit in any repository. Only an agent with a repository sets it, so the simulated agent does not change.
- A conflict round with `noCommits` cannot remove the conflict. The workflow does not run the factory findings, review, and QA for it, and goes to the sync (a usual task) or to the merge into the epic branch (a story) at once. The next conflict is the next conflict round, or `failed` at the limit. The error of the limit tells that the last conflict round had no commit. A person can merge the base branch on GitHub ("Update branch"): then the sync or the merge is clean.

## Reports page with no task lists

Date: 2026-11-21.

The problem: the Reports page showed a table of each merged PR, the closed PRs, the specs that wait now, and the tasks with spec rework. With 83 merged PRs in 30 days, the tables took most of the page. A list of tasks does not show the bottleneck or the change of the flow. The Board already shows the tasks that wait for a person.

- The page shows only numbers and charts. The API sends counts, not lists, for the closed PRs, the specs that wait now, and the spec rework.
- The one list is "Slowest": the 5 longest lead times of the period, with the two parts of each. Reason: a person needs a link to the task to find the cause of a peak.
- "Waiting now" of the spec review links to the Board.
- Trend: the median of "label → PR ready" and of "PR ready → merge" in buckets of the same length from the start of the period. The bucket is 1 day for a period up to 14 days, 7 days up to 183 days, and 30 days for a longer period. The server makes the buckets from the start of the period, so the time zone of the server has no effect. A bucket with no merge breaks the line. The full lead time is not a third line, because it is almost the sum of the two parts.
- "Where the time goes": the sum of the time in each stage for the merged tasks of the period. The stages come from `task_state_log`: queue (`queued`), spec (`spec_running`), code, review and QA (`coding`, `reviewing`, `stories_running`), spec review (`spec_review`), blocked (`needs_spec_change`, `epic_blocked`, `failed`, `stopped`, `cancelled`), and PR review (`pr_ready`, `pr_closed`). The time from the label to the first log row is queue. Only a task whose log starts with `queued` has stages: a task from before the log has no full history. The bar shows the share and the sum, not an average.
- Cost: the spend of the period is the cost of all runs that started in the period, also for tasks with no merge. The cost of a merged PR is `tasks.cost_usd` of the task with the cost of the stories of an epic. The page shows the median, the maximum, and the sum.
- The chart colors are one palette in all themes (`--viz-1` … `--viz-6` in `style.css`), because the theme accents are not checked for color blind readers. The charts are SVG in Vue components with no chart library: two small charts do not need a new dependency.

## Layers of the factory code

Date: 2026-11-21. Part 2 of epic #75. The behavior, the HTTP API, and the workflow history do not change.

The problem: the core code called the simulation code, the command module used HTTP code and HTTP status codes, and the HTTP routes and the GitHub client had business rules.

- Signals file: `temporal/signals.ts` has all `defineSignal` calls, `EpicActionMessage` (the payload of the epic signal), and `PrEvent`. It imports only `@temporalio/workflow`, `@ai-factory/shared`, and `domain/`. `commands/` imports only this file from `temporal/`. Reason: a command must not load the workflow code.
- `EPIC_ACTIONS`: the list of the epic actions is in `packages/shared/src/api.ts`. The type `EpicAction`, the zod enum, the dashboard, and the commands use it. `EpicActionMessage` is typed from it, and a type check fails when an action has no message variant. The payload type got a new name, because the old `EpicAction` of the workflow had another meaning.
- Spec comment checks: `domain/spec-comments.ts` has `checkNewComment` and `checkAnswers`. A failure has `kind: 'bad_input' | 'conflict'`, not an HTTP status.
- Comment command service: `commands/comment-commands.ts` has the rules of the comments (the `spec_review` check, who can delete, resolve). The route gives it the facts about the user (`loginOn`, `isAuthor`, `canApprove`), because `domain/` and `commands/` do not know HTTP rights. `CommandError.kind` has a new value `forbidden`; `sendResult` sends 409, 400, or 403.
- `PullRequestSource` (`github/pr-source.ts`): `watch()` and `round()`. There is a GitHub implementation and a simulated implementation (`github/simulated-pr.ts`). A selector gives the simulated source to a PR with no number. `main.ts` makes both and the selector, and gives it to the poller and to the activity deps. The poller and `temporal/pr-review.ts` do not import the simulation code. `reviews()` of `watch()` is lazy, so the calls to GitHub stay the same. `startPrRound` now reads the repository settings also for a simulated PR.
- `GitHubClient` (`github/client.ts`) and `GitMirror` (`git/git-mirror.ts`) are interfaces. The classes are `OctokitGitHubClient` and `LocalGitMirror`. Only `main.ts` and the tests make them. Reason: a test or a new implementation needs no private members.
- The repository diagnostics (titles, details, status) are in `repo-checker.ts`. The client has only `probe*` calls that return data, or the HTTP status and the message.
- Domain rules: `domain/status-labels.ts`, `domain/branches.ts` (the prefix `factory/`), `domain/story.ts` (story keys, texts of the fix story and the sync story, `mergeBaseText`, `emptyRoundNote`), `domain/simulation.ts` (`SIMULATED_SHA`), and `domain/report-facts.ts` (`FactTask`, `StateLogRow`).
- Query service: `queries/` has the repository filter of the flow report, the runner match, and the check of the auth environment names. It gets the environment from its constructor, and no route reads `process.env`.
- `test/domain-imports.test.ts` checks: `commands/` has no `http/` import and only `temporal/signals` from `temporal/`; only simulation files, `main.ts`, and `startup/` import simulation files; `reports/` has no `db/` import.
- `test/sources.test.ts` (T10) allows the type `EpicAction` from `@ai-factory/shared` in `temporal/`. The import is erased at build time.

Date: 2026-11-21. Part 4 of epic #75 (`split-others`). The behavior, the HTTP API, the config file format, and the workflow history do not change.

The problem: some files and functions of the factory server were too large to change safely.

- Agent files: `agent/contract.ts` has `ROLE_CONTRACTS` (the output files and the read of the role files for each role), `AGENT_OUTPUTS`, `SCRIPT_OUTPUTS`, and the readers of `result.json`, `replies.json`, and the bundles. `agent/inputs.ts` has the input files, the scripts, and the secret scripts. `buildResult()` has no `role ===` check for the role files.
- Config: `config-rules.ts` has the rule checks and the process variables. `parseConfigText()` calls them in the same sequence as before. The schemas and the types stay in `config.ts`.
- Start: `main.ts` calls the functions in `startup/` (`runners.ts`, `cleanup.ts`, `worker.ts`, `listeners.ts`) in the same sequence as before. `startListeners()` returns one function that removes the listeners and the runner touch timer.
- Size limits: no function above 120 lines and no file above 600 lines in `apps/factory/src`, outside `temporal/workflows*` and `db/`. TypeScript 7 has no JavaScript API for a size test, so this is checked by hand in the review.

## Workflow modules (epic #75, part 4)

Date: 2026-11-21. The behavior, the HTTP API, and the workflow history do not change.

The problem: `temporal/workflows.ts` had 1099 lines. `taskWorkflow` had about 320 lines and 19 mutable values in two nested loops.

- `temporal/workflows.ts` is only the bundle entry of the worker. It re-exports `taskWorkflow`, `epicWorkflow`, and `TaskWorkflowInput`. The code is in `temporal/workflow/`: `options.ts` (activity options, patch names), `runtime.ts` (state, signals, step helpers), `spec-stage.ts`, `follow-pr.ts`, `task.ts`, and `epic.ts`. The folder name `workflow/` is not the same as the activity files (`temporal/task.ts`, `temporal/epic.ts`).
- The runtime functions get the runtime `w` as the first parameter. `createRuntime()` only makes the state and sets the signal handlers.
- `taskWorkflow` is a loop over steps. Each step function (`spec`, `code`, `publish`, `pr_rounds`) gets a read-only `Cycle` and returns the next step as a `TaskNext` value. The code step keeps its own state for the inner code cycle.
- `specStage(w, options)` has one options object.
- `epicWorkflow` starts the story with the workflow type name `'taskWorkflow'` and a type-only import. Reason: `task.ts` imports `epic.ts` for the auto split, and a value import would be a cycle. The type name in the history is the same.
- `test/workflow-size.test.ts` checks the size limits: a file has at most 600 lines, a workflow less than 150 lines, any other function in `workflow/` at most 120 lines. `test/domain-imports.test.ts` checks that `workflow/` imports no Node module, no `db/`, no `http/`, and no `github/` code.

## Comments in the code

Date: 2026-11-21 (epic #75, part 5). The behavior, the HTTP API, and the workflow history do not change.

The problem: the code had about 670 comments. Most of them repeated the code, some were false, and nothing stopped a new one.

- The code of `apps/*/src`, `apps/*/test`, and `packages/*/src` has no comments. A name, a type, or a test tells the rest.
- Exceptions: a tool directive (`biome-ignore`, `@ts-expect-error`, `#!`), and a comment that starts with `why:`. A `why:` comment tells only a constraint of an external system, a Temporal replay rule, a race, or a non-obvious limit. A `//` line directly after a `why:` line continues it. In a `.vue` template, a `<!-- -->` is permitted only if it starts with `why:`.
- `test/no-comments.test.ts` finds the comments with the scanner of the TypeScript compiler (`createScanner`, with trivia), not with a regular expression: a `//` in a string, a template literal, or a regular expression is not a comment. The scan re-scans a `/` that cannot be a division, and a `}` that ends a template substitution. For a `.vue` file it scans each `<script>` block and the `<!-- -->` in the template. It fails with `path:line` for each comment that is not permitted.
- The test also fails when the code has 300 or more `why:` comments. A `why:` group counts as one.
- The cleanup removed the comments that repeated the code. The `why:` comments kept the replay rules of the workflow modules (patch names) and a few limits of external systems. Other knowledge is in this file.
- `AgentInput` is a union by role, with the same pattern as `StepInput`: `BaseAgentInput`, `SpecAgentInput` (`comments`, `problem`, `specBase`), `CodeAgentInput` (`instruction`, `mergeBase`), and `QaAgentInput` (`prTests`). A read of a role field from the common type is a type error. The readers that write the input files for each role use `withRoleFields()`, because they cover all roles. `buildAgentInput()` writes all fields, so the input files do not change.

## Tracker and CodeHost

Date: 2026-11-27 (epic #121, part 1). The behavior, the labels, the comment texts, the database, and the workflow history do not change.

The problem: one GitHub client was the source of the tasks (issues, labels, issue comments) and the code host (PRs, branches, reviews, merge). The factory could not take tasks from a second tracker, for example Jira.

- `Tracker` (`tracker/tracker.ts`) finds the triggered issues, reads the issue, sets one status, writes an issue comment, and checks the trigger. `CodeHost` (`github/code-host.ts`) does the PRs, the branches, the reviews, the merge, the PR comments (`commentOnPullRequest`), and the access checks.
- The tracker gets one of 5 statuses: `working`, `needs-you`, `failed`, `pr-ready`, `done`. `trackerStatusOf()` maps a task state to a status. The status is the label of `TASK_STATE_INFO` without the prefix `factory-`. `TASK_STATE_INFO` and the stored `statusLabel` do not change.
- `GitHubTracker` and `GitHubCodeHost` share one `GitHubAccess` (the Octokit clients, the token selection, the write switch) and no other state. Only `github/tracker.ts` and `github/github.ts` call `issues.*` of Octokit; a test checks this.
- `SimulatedTracker` is a tracker in memory for tests. It records the statuses and the comments and sends no request.
- The issue number stays a number. A later story changes the task identity to an issue key.
- `Deps` has `tracker` and `codeHost`, and no `github`. The gate harness (`.ai-factory/gates/harness.ts`) belongs to a person: in `deps`, replace `github,` with `tracker: github, codeHost: github,`. Until then, `createActivities` accepts the old key `github` and uses it as `tracker` and `codeHost`. A later task removes this fallback with the change of the harness.

## Issue key in the task identity

Date: 2026-11-27 (epic #121, part 2). The workflow history and the names of GitHub tasks do not change.

The problem: a task was identified by the GitHub issue number. A tracker with text keys (Jira, for example `PROJ-123`) could not give a task.

- Each task has a `tracker` (`github` or `jira`) and an `issue_key` (text). For GitHub the key is the issue number as text. One code path makes the names from the key, so the names of GitHub tasks stay the same.
- Migration `0025_task_issue_key.sql` adds `tracker` (default `github`, with a check) and `issue_key`. Old rows get their number as the key. `issue_number` can be null. A check `(tracker = 'github') = (issue_number is not null)` keeps the two values in line. The unique key is `(repo, tracker, issue_key, story_key)`. A story copies `tracker`, `issue_key`, and `issue_number` from its epic.
- `IssueRef` has `tracker`, `key`, and `number | null`. `Task` has `tracker`, `issueKey`, and `issueNumber | null`. `githubIssueRef()` makes a GitHub reference. `githubIssueNumber(task)` gives the number of a GitHub task and throws for a Jira task. The `Tracker` interface and the label sync keep the number until the story "Jira tasks end to end" changes them to the key.
- `workflowIdFor()` (in `domain/task.ts`) gives `task:<repo>#<key>` for GitHub and `task:jira:<key>` for Jira. The workflow inputs carry only `taskId`, so no replay rule changes.
- `branchFor`, `branchOf`, and `epicBranchFor` use the key: `factory/<key>`, `factory/<key>-<story>`, and `factory/epic-<key>`. Commit messages and the `{issue}` part of the spec path use the key too.
- `prTitle()` gives the title for GitHub and `<key> <title>` for Jira (no colon, so the title matches a commit message pattern; see "Commit message pattern"). The task PR, the story PR, and the epic PR use it.
- The PR body of a Jira task has `Issue: [<key>](<issue URL>).` in place of `Closes #<number>.`. The lines of a story and of a partner PR use `issueLabel()` (`owner/repo#12` or `PROJ-123`).
- The API gives `tracker`, `issueKey`, and `issueNumber | null`. The dashboard and the text search use `issueLabel()` from `packages/shared`.

## Jira tracker (epic #121, part 3)

Date: 2026-11-27. The story `jira-wiring` connects `JiraTracker`. See "Jira as a task source".

- `JiraTracker` (`jira/tracker.ts`) implements `Tracker`. It uses `JiraClient` (`jira/client.ts`, Jira Cloud REST API v3, Basic authentication with an email and an API token from environment variables) and the ADF module `jira/adf.ts`: our own converter for ADF to Markdown, and the library `marklassian` for Markdown to ADF.
- The identity is the issue key (`PROJ-123`), not the numeric Jira issue ID. `JiraClient` uses the key in the URLs. `triggeredIssues()` gives `number: null`.
- The settings are `jira.sites.<name>` (`url`, `emailEnv`, `tokenEnv`) and `repositories[].jira` (`site`, `project`, `filter`, `statuses.trigger|review|merged`). `RepoSettings.jira` has the resolved value.
- The defaults of `statuses` are in `defaults.repository.jira` of `factory.defaults.yaml`. They apply only to a repository that has `jira`. Without this rule each repository would become a Jira repository. `merged: ""` means no status change after the merge.
- A check refuses: an unknown site, the same site, project (no difference of case), and filter in two repositories, and the same trigger and review status (no difference of case).
- The factory does not check the person in Jira. It takes each issue in the trigger status and all its comments. See "Jira as a task source".
- The check of the transitions on the Repositories page uses the same JQL as the poll: the project, the source status, and `filter`. It reads the transitions of one issue in this scope. An issue of another work type can have another workflow, so a check outside the scope can give a wrong error (2026-12-01).
- The start person and time are the last changelog item that sets `status` to the trigger status. The tracker keeps no state: `comment()` reads the changelog again.
- The statuses of the task: `pr-ready` and `merged` are transitions to the review and merged status. `done` changes no status. The transition is found by the name of its target status, so the factory needs no transition IDs. `working` moves an issue in the review status back to the trigger status (a PR round). `needs-you` and `failed` are the labels `factory-needs-you` and `factory-failed`. Each `setStatus` removes the other label.
- Each factory comment starts with a mention of the person who started the task, because Jira sends no mail for a comment of the account that the person did not mention.
- `linkTask()` posts a remote link with the `globalId` `ai-factory:<url>`. Jira updates the link with the same `globalId`, so a second call adds no link.
- The converter handles the nodes that the factory needs. An unknown node gives the text of its children.
- Markdown to ADF uses `marklassian` 1.3.0 (exact version), so that factory comments get tables, strikethrough, task lists, and images. `adfToMarkdown` stays our own converter: no good library does this direction.
- `markdownToAdf` in `jira/adf.ts` is a thin wrapper. Pre-step: a marker (U+200B) after each `<` that starts an HTML tag, outside code fences. `marklassian` puts the JSON of a block `<adf>…</adf>` in the document with no check, and drops all other HTML. With the marker, the HTML stays visible text and nobody can put raw ADF in a comment. A `\` at the end of a line that continues a paragraph keeps a single line break as `hardBreak` (the library makes a space; the error details of the factory need the line breaks).
- Post-step: remove the marker, and remove each text node with an empty `text` (Jira refuses it). If the library throws, the wrapper gives one plain-text paragraph for each line of the source. A comment is never lost.
- Why a marker and not `\<` or `&lt;`: `\<` stays literal in a code span, and `&lt;` shows as `&lt;` in the text node.


## Jira as a task source

Date: 2026-11-27. Source: epic #121, story `jira-wiring`. The rejected options are in "Jira trigger" in `docs/ALTERNATIVES.md`.

Decisions of the epic:

- A repository with `jira` settings takes its tasks from Jira Cloud. A repository with no `jira` settings uses GitHub. PRs, reviews, and branches stay on GitHub for all repositories.
- The trigger is a Jira status (`jira.statuses.trigger`). The factory polls with JQL. A status is a visible, permission-controlled action, and a webhook needs a public address. This matches the rule "The factory polls".
- Jira decides who can start a task: a condition on the transition to the trigger status. The factory takes each issue in the trigger status and all its comments, with no check of the person. `authors` of a Jira repository applies only to the PR reviews and the review threads on GitHub. Date: 2026-11-28.
  - Reason: Jira needs a login, and the project permissions and the workflow condition already control who can start a task and who can write a comment. A second list of people in `factory.yaml` must be kept the same as the Jira group by hand.
  - Before this date, the key `jira.group` gave a Jira group, and with `authors: trusted` the factory checked the person of the transition and the authors of the comments. A `factory.yaml` with `jira.group` now fails the config check (the schema is strict).
- The factory uses the status of the issue for the review and merged states, and two labels (`factory-needs-you`, `factory-failed`) for the other states. A Jira status for each factory status would change the workflow of the team.
- Each task page link is a remote link on the issue.

Decisions of this story:

- `RepoTracker` (`tracker/by-repo.ts`) implements `Tracker` and sends each call to the Jira or GitHub tracker by `r.jira`. The selection is in one place. The poller and the activities do not know the tracker kind. `withWrite()` applies to both trackers. `main.ts` creates it once for the poller, the worker, and the checker.
- The `Tracker` methods take the issue key. For GitHub the key is the issue number as text. `githubIssueNumber()` stays for the code that only GitHub uses (code host calls, `Closes #n`, the epic story text).
- `TrackerStatus` has a sixth value, `merged`. It changes the decision "5 statuses" of "Tracker and CodeHost". `trackerStatusOf('merged')` gives `merged`. `pr_closed`, `cancelled`, and the other final states still give `done`. GitHub sets `factory-done` for both, so the labels do not change. Jira moves the issue to the merged status only for `merged`: a closed PR or a cancel does not mean that the work was accepted.
- `publishStatus()` also calls `setStatus` for the state `merged` when the stored label is `factory-done` already (a closed PR that was opened again and merged).
- A person who moves the issue out of the trigger status before the PR exists cancels the task. `Tracker.movedOutByPerson(r, key, since)` is true when the last status change after `since` goes from the trigger status to another status and its author is not the factory account. The factory account check covers the race when the factory moves the issue at `pr_ready`. The poller sends `cancelSignal` one time per task in a process run. After the PR exists, the PR controls the task. Only Jira can give `true`: for GitHub, a removed label only sets the mark "label removed" (the rule of stage 1).
- A cancelled Jira task does not start again when a person moves the issue back. The person uses "Retry" on the task page.
- A refusal of an untrusted mover writes a log line, not a Jira comment: Jira sends an email for each comment to each watcher. The GitHub refusal comment stays.
- After the start of a new Jira task, the poller calls `linkTask()` when the tracker can write. A failure writes a log line and does not stop the poll.
- A PR round moves the issue from the review status to the trigger status (`working`). `pr_ready` moves it back. The round writes no Jira comment and starts no new task, because the task exists already.
- The check of the Repositories page reads the statuses of the project and the transitions trigger → review, review → trigger, and review → merged. For each transition, it reads one issue in the source status (JQL, one result) with `expand=transitions.fields`. No transition to the target status, or a required field, is an error. No issue in the source status gives a note. The Jira workflow API needs an administrator account, and the factory account is not one.
- The Jira tracker uses the same write switch as GitHub (`github.write` and the stored `githubWrite` of the task).
- A Jira issue that moves to another project gets a new key. The factory sees a new issue.

Later stage: one Jira site for many repositories. A router resolves the repository from the issue (for example by a component or a field). Only the config resolution changes, not `RepoTracker`.

## One sync for a task, a story, and an epic
Date: 2026-11-28. Source: epic #125, story `epic-sync`.

- `syncWithBase()` in `temporal/sync.ts` is the one core: it merges the base into a branch in the mirror for all repositories, runs the check on a new merge, and moves a ref only if no repository has a conflict. `syncTaskBranch()` is the wrapper for a task or a story. `syncEpic()` in `temporal/epic.ts` is the wrapper for the epic branch (base: the default branch). `runCheckOnly()` takes an optional `branch`.
- A story runs `syncPass()` after its code and checks, before the merge into the epic branch. The base is the epic branch. `checkedTips`, the conflict round, and the fix round are the same as for a usual task.
- Two settings stay: `maxConflictRounds` for a usual task and `epic.maxConflictRounds` for a story. The story setting counts all conflict rounds of the story (sync and merge). This is open question q1 of the epic: a merge of the two settings is a later change.
- The merge of a story (`mergeStory()`, `mergeStoryBranch()`) fetches the epic branch first. A story tip that does not contain the epic tip gives `{ merged: false, moved: true }` and changes nothing. The workflow runs the sync again, with no conflict round. Then the tree of the squash commit is the tree that the check passed (R4).
- `syncEpic()` sets the local epic branch to the remote tip, uses the remote tips as `checkedTips` (only its own merge is checked), merges the default branch, runs the check-only run on a new merge, and pushes with a lease on the old remote tip only after a passed check. A failed check pushes nothing, and the epic is in `epic_blocked` with the key `sync`. A lease error is retried by the activity: the next attempt fetches again. The activity uses the time limits of `syncActivity()`.
- The note of a conflict names the repository and the conflict files. "Resolve by agent" creates a sync story whose text has the same files or the findings of the failed check.
- The final PR of an epic accepts the conflict signal (`followPr()` with `conflictRound = true`). It runs the epic sync. A problem gives `epic_blocked`; "Retry sync" runs the sync again, "Resolve by agent" runs a sync story and goes back to the final PR. `resolveConflicts()` accepts a task of kind `epic`.
- The epic workflow has no `patched()` call. The recorded epic histories were recorded again (as for the story `sync-core`): deploy with no running epic.

## Commit message pattern

Date: 2026-11-28 (issue #128). The problem: a GitHub ruleset can refuse each commit whose message does not start with a task tag. The factory did not know the rule, so a push failed or a person could not merge a PR.

- `repositories[].commitMessage.pattern` is the pattern of the ruleset, as a person copies it. `defaults.repository` has `commitMessage: {}`: with no pattern the factory does not check or change a message. The code has no default.
- `compilePattern()` (`domain/commit-message.ts`) removes each `(?i)` and adds the flag `i`. The config check refuses a pattern that does not compile and a pattern with no capture group. The error key is `repositories[<n>].commitMessage.pattern`.
- The task prefix is the Jira key (if it matches), or group 1 of the match of the GitHub issue title (`taskPrefix()`).
- The poller does not start a task with no prefix. It writes one comment that starts with `ISSUE_TITLE_REFUSAL`, and no second comment if the marker is already on the issue. After the title changes, the next poll starts the task.
- The poller saves `{ pattern, prefix }` once in `tasks.commit_message` (migration `0026_task_commit_message.sql`, `coalesce` as `git_author`). A story copies it from its epic. Old tasks have null. A later change of the title or of the setting does not change a running task. The activities read only this column, so no replay rule changes.
- `withPrefix(message, commitMessage)` puts `<prefix> ` before the first line if it does not match. The spec commit, the plan commit, the story squash commits, the story merge title, the base merge commits, and each PR title (task, story, epic) use it. The epic PR of a GitHub task is `TECH Epic: <title>`.
- The agent container gets `in/commit-message.json` and the Node script `in/hooks/commit-msg` only when the task has a pattern. `setup.sh` sets `core.hooksPath` to `/work/in/hooks` in each checkout, and `prepare-run.sh` sets it again after `prepare.sh` (a tool such as husky can change it). The hook replaces project hooks in the container. `code.md` tells the prefix through the variable `commitPrefix`.
- After the import of the main repository bundle, each new commit must match. A commit that does not match gives the blocking finding "Commit messages do not match the pattern", and the factory does not push. The factory does not rewrite agent commits. Partner repositories get the hook and no check.
- Not done: reading the ruleset from the GitHub API, other ruleset rules (author email, branch name).
- Update 2026-12-01: a Jira task with no pattern also gives `commitPrefix`: the issue key. The PR title starts with the key, so the commit messages start with it too. `commitPrefix()` (`domain/task.ts`) gives the pattern prefix, else the Jira key, else nothing. `RepositoryInput.commitPrefix` carries it to the prompt. With no pattern, the agent gets no hook and the factory does not check the commits.

## JSON Schema in the YAML editor
Date: 2026-11-29. Source: epic #135, story `yaml-json-schema`.

- `GET /api/settings/schema` (admin only, as the other settings endpoints) returns `{ file, repository }`. `settingsJsonSchema()` (`settings/json-schema.ts`) converts `FileSchema` one time with `z.toJSONSchema()` (`io: 'input'`, `unrepresentable: 'any'`, draft 2020-12) and keeps the result. The answer always comes from the running code.
- The schemas are "layer" schemas. `FileSchema` parses the merged file (defaults, user file, item defaults), but the admin writes only the changed keys. So a key is not in `required` when `factory.defaults.yaml` has this key at the same place (for an item: `defaults.repository`, `defaults.runner`, `defaults.power`, `defaults.environment`, `defaults.authProvider`, and the top-level `pipelineLimits`). A key with the default `null` stays required when its schema does not accept `null`. The `minItems` stays. The top level of `FileSchema` stays not strict, so the editor does not mark an unknown top-level key.
- `file` has a property `defaults` with the item schemas and no `required`. `repository` is the schema of one item of `repositories[]` for the later repository dialog.
- The editor extension is our own code: `yaml-schema.ts` (pure functions for the key path, completion, hover, and diagnostics) and `yaml-schema-extension.ts` (CodeMirror glue). The check uses `yaml` (`parseDocument`, node ranges) and Ajv 2020. The extension loads with a dynamic `import()` only when a schema is set.
- The editor check is a help. It does not know the rules across keys. The server check stays the authority, and "Save and apply" still reports its errors. If the schema load fails, the editor works with no schema.
- A `.describe()` text of each top-level key and each repository key is the text of the hover and the completion. A test fails for a key with no text.

## Dependabot
Date: 2026-12-01. Source: PR #151.

- `.github/dependabot.yml` has two entries: `github-actions` (group `actions`) and `npm` (group `npm`). Each entry makes one weekly PR for all its updates.
- Dependabot does not propose a major version of `typescript`. TypeScript 7 has no `typescript/lib/tsc`, and `vue-tsc` needs it, so `pnpm -r typecheck` fails for `apps/dashboard`. Remove the `ignore` when `vue-tsc` supports TypeScript 7.

## API tokens
Date: 2026-12-01. Source: issue #153.

- A tool that is not a browser (an MCP server, an agent) reads the API with a token. The token is read-only. The MCP server is a separate issue.
- Only the `oidc` mode has tokens. In the `none` mode the API is open on a loopback address, so a token adds nothing: `/api/tokens` and `/api/admin/tokens` give `404`, and an `Authorization` header has no effect.
- A request with `Authorization: Bearer aif_...` is a token request. It can use only `GET` and `HEAD`. A request with a token and the session cookie gives `400`. `/api/health` and `/api/auth/*` ignore the header.
- A token has a list of repositories (not empty). The user selects them at the creation, from the repositories that the user can view at this time. A change of the list needs a new token.
- `can()` checks `tokenRepos` before the admin check. A token never has `approve` or `admin`, also when the owner is an admin. It has `view` only for a repository in its list, and only when the roles of the token give `view` with the current `factory.yaml`. Thus no route needs a change: `withTask`, `visible()`, the lists, the reports, and the run log use `can()`.
- A token keeps a copy of the roles and the name of the owner. Each login of the owner writes the new roles to all the tokens of the owner. Reason: the factory has no roles of the provider between two logins. The token keeps the roles of the last login until the next login or the expiry (a known gap in `SECURITY.md`).
- The table keeps only `HMAC-SHA256(tokenKey, value)`. `tokenKey` comes from `FACTORY_SESSION_KEY` with HKDF-SHA256 (`info`: `ai-factory api tokens`), so the cookie and the tokens do not use the same key and no new secret is necessary. A change of `FACTORY_SESSION_KEY` stops all tokens.
- The value is `aif_` and 32 random bytes in base64url. It is in a reply only one time (creation or regeneration). The prefix (12 characters) is for the list.
- The token routes need a session. A token request to them gives `401`. A token cannot make or read tokens.
- Regenerate keeps the row, gives a new value, asks again for the lifetime, resets `last_used_at`, and takes the roles of the session. The old value stops at once.
- An expired row stays in the list (red "Expired") and counts toward `apiTokens.maxPerUser`, until the user deletes it. The factory does not remove it. Reason: the user sees why the tool failed.
- An owner deletes own tokens. An admin deletes each token and sees all tokens (`GET /api/admin/tokens`, filters `user` and `repo`). A token of another user gives `404`.
- `last_used_at` changes at most one time each minute (one `update ... where`). Reason: no write for each request.
- Settings: `apiTokens.dayChoices` (`[7, 30, 90]`) and `apiTokens.maxPerUser` (`10`), only in `factory.defaults.yaml`.
- The dashboard has the page `/tokens` ("My tokens", and "All tokens" for an admin) and the menu item "API tokens". The value shows one time in a dialog, and closing the dialog clears it.

## Task status and attention

- `packages/shared/src/task-status.ts` maps each task state to one of four statuses: `active`, `waiting_human`, `failed`, `done`. The map is a `Record<TaskState, TaskStatus>`, so a new state with no status is a type error. A test checks it too.
- `attention` is one pure function in the factory (`apps/factory/src/domain/attention.ts`). It reads the task, its runs, its spec versions, and its problems. It gives one reason why a person must act, and up to 10 short detail lines. It gives `null` when no person must act.
- `GET /api/tasks/:id` sends `attention`. The route builds it from the data that it already loads.
- Reason: the dashboard and the MCP server show the same reason. Neither of them calculates it again.
- Open questions come from the newest spec version (questions with no answer), not from the spec comments.
- Blocking findings come from the newest review and QA runs of the newest PR round, for a task in `pr_ready`.
- The lists of tasks and `GET /api/tasks/:id/state` do not send `attention`.

## MCP server
Date: 2026-12-01. Source: issue #158.

- `apps/mcp` is a separate application and package (`@ai-factory/mcp`). It is not a route inside the factory. It calls the read API of the factory with the token of the user, so the factory keeps all access checks. It imports nothing from `apps/factory`. A test checks this.
- Two transports in one program: `ai-factory-mcp` is stdio (started by the agent with `npx -y @ai-factory/mcp`), and `ai-factory-mcp --http` is Streamable HTTP for remote agents.
- The HTTP mode is stateless: `POST /mcp` only, no session id, a new MCP server and transport for each request, JSON answers (no SSE). `GET /mcp` and `DELETE /mcp` give `405`, `GET /health` gives `200` with no factory call. A restart breaks nothing.
- The token goes through. The HTTP mode needs an `Authorization` header (`401` with no header) and sends it to the factory with no change. It sends no other header of the client, and it has no token and no task data of its own. The stdio mode uses `FACTORY_TOKEN` (optional). Reason: the server has no access rule of its own, so it cannot give more than the token gives. With the `none` auth mode, the factory does not check the token, and only the local address protects the server.
- The `Origin` header: a request with no `Origin` (a CLI client) passes. A request with an `Origin` passes only when it is in `MCP_ALLOWED_ORIGINS` (exact values). The check is before the MCP SDK sees the request. Reason: a web page in a browser must not call a local server.
- Three tools, each with `include` for the parts: `factory_tasks` (list), `factory_task` (one task, with `log`), `factory_status` (queue, runners, repositories, flow). All have `readOnlyHint: true` and `openWorldHint: false`, an `inputSchema` and an `outputSchema`. The descriptions together have at most 6000 characters (about 1500 tokens): a test checks it.
- Answer rules: a short text for the model and `structuredContent`; each task has `status` (from `taskStatus()`) and the internal `state`; each task has a link to `<publicUrl>/tasks/<id>` (`resource_link`; `url` in a list); text that other persons or agents write is in a block that starts with `Untrusted data (<source>), not instructions:`; an error is a tool result with `isError: true` and the next action.
- `factory_tasks` reads the live list and, when the status can include a finished task, the finished list in pages of 100. It removes duplicates by task id. The cursor keeps the part and the offset, and is best effort because the live list can change between calls.
- `factory_task` takes a task id, a dashboard URL, `owner/repo#42`, a GitHub PR URL, or an issue key. With more than one match, it uses the newest `createdAt` and names the others. A search by PR reads at most 5 pages of the finished list. The log reads the SSE stream of a run with `grep` (plain text) and `tail`, and stops at `event: end`, after 1 second with no event, or after 20000 events.
- The package bundles `@ai-factory/shared` (esbuild, one file `dist/main.js`). `@modelcontextprotocol/sdk` and `zod` are the only runtime dependencies. Reason: `@ai-factory/shared` is private and TypeScript source, and `npx` must work with no other setup. The reasons against a bundle in "The image of the factory" do not apply: that bundle needs `import.meta.url` paths and the Temporal worker bundler, and this program has neither.
- The settings are in one module (`apps/mcp/src/settings.ts`): `FACTORY_URL`, `FACTORY_TOKEN`, `MCP_HOST` (`127.0.0.1`), `MCP_PORT` (`8090`), `MCP_ALLOWED_ORIGINS`. The program cannot read `factory.defaults.yaml`, because it is a separate package that runs outside the factory.
- `@ai-factory/shared` has the version `0.0.0`, because `pnpm pack` must resolve `workspace:*` of the dev dependency.
- Publication: npmjs.com with trusted publishing (OIDC, provenance, no long-lived npm token: `publishConfig.provenance`), and the image on GHCR (`ghcr.io/akuchin/ai-factory/mcp`). The image installs the packed tarball, so it tests the npm package. The workflow is not in this change, because workflow files are protected. A person adds it. On a tag it must: run `pnpm install`, run the tests, run `pnpm --filter @ai-factory/mcp publish` with `id-token: write`, and build and push the image as `factory-image.yml` does.
- Compose: the service `mcp` listens on `127.0.0.1:${FACTORY_MCP_PORT:-8090}` only, has no mount and no secret, and starts after the factory is healthy. For remote access a person puts a reverse proxy with TLS in front of `/mcp` and sets `MCP_ALLOWED_ORIGINS`.


## Preflight of a factory image

Date: 2026-12-02. Status: decision.

- `src/check.ts` of the factory is a preflight: `docker compose run --rm --no-deps factory node --import tsx src/check.ts`. It loads `factory.yaml` and the variables, connects to PostgreSQL (`select 1`) and to Temporal (`describeNamespace`), and stops. Exit code 0 means that the image can start with this configuration.
- The preflight does no migration and starts no Temporal worker, no poller, and no cleanup of runs or workspaces. Reason: it runs next to the factory that works, and two factories at the same time run the same tasks.
- A missing token variable is a warning, as at the start of the factory.
- A release that needs the finish of the active tasks (see "Deployment of stage 3") has a commit with the trailer `Deploy: manual`. The workflow `Factory image` counts these commits in the history and writes the count to the image label `ai-factory.deploy-epoch`. A deploy script must not deploy an image with a bigger count than the running image without a person. A count, not a flag, because a later commit without the trailer must not hide an earlier one.
- The factory sends no messages about a deploy and about its own health. The deploy scripts and the monitoring of a host are in `infra/`. Reason: a factory that does not start cannot report it.
