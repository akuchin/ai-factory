## Summary

**Problem**
- Each agent run copies the full Git history of each repository to the container. In an old repository this is many times larger than the files, and each spec, code, review, QA, and fix run copies it again, also to remote runners.

**Idea**
- A new pipeline choice lets a repository get a shortened history. The factory finds the newest commit that all branches of the run share, and copies only the commits from this shared commit up to the branch tips. Merge, diff against the base, and the return of new commits still work, because all branches meet in this shared commit.
- Git cannot pack a shortened history in its usual one-file transfer format, so the factory sends a small packed copy of a shortened repository instead. The factory copy of the repository keeps the full history.

**What the agent will do**
1. Add the setting (values "full" and "shallow", default "full") to the pipeline schema, the defaults file `apps/factory/factory.defaults.yaml`, the shared pipeline type, and `docs/PIPELINE.md`, so each layer can set it.
2. Add a method to the factory mirror (`apps/factory/src/git/mirror.ts`) that finds the shared commit and makes the shortened repository as one archive file.
3. Use this method in `apps/factory/src/temporal/agent-input.ts` for the main repository and each extra repository of the run, and log the mode, the shared commit, and the size.
4. Unpack the archive in the container start script `apps/factory/scripts/setup.sh`, and tell the agent in the prompt that the old history is not there.
5. Record the decision in `docs/DECISIONS.md` and the rejected approaches in `docs/ALTERNATIVES.md`, and add tests with real Git repositories.

**Result**
- Before: each run copies the full history of each repository. After, with "shallow": each run copies only the recent commits that the task needs.

**No change**
- With "full" (the default), the run input and the container start are the same as now. The end-of-run script, the import of new commits, and the PR step do not change. Tasks that started before this change keep the full history.

**Risks and assumptions**
- A build that reads old history or tags (for example `git describe`) can fail with "shallow". The documents tell this.
- The agent images have `tar`. All current images are based on Debian.
- When there is no shared commit, or the short history is not smaller, the factory sends the full history and writes a log line.

## Goal

Make the Git input of a run smaller for a repository with a long history, with no change to what the agents can do with the task branch.

## Current behavior

- `prepareRepository()` (`apps/factory/src/temporal/agent-input.ts`) calls `mirror.bundle()` with `refs/remotes/origin/<base>`, `refs/remotes/origin/<default>` for a story, and `refs/heads/<branch>` if the task branch is in the mirror. `git bundle create` puts all history of these refs in the bundle.
- `inputBundle()` (`apps/factory/src/agent/inputs.ts`) writes `in/repo.bundle` and `in/with/<path>.bundle`.
- `setup.sh` `checkout()` runs `git fetch` from the bundle file for the same ref names, then removes the bundle.
- `describeCheckout()` logs `Bundle: <n> MB.`
- `collectInputs()` computes `specBase` (`lastSpec.baseSha`) after `prepareRepository()`. The spec and plan prompts use `git diff <specBase> origin/<base>`.
- `finish.sh` makes `out/branch.bundle` with `git bundle create refs/heads/<branch> ^<start>`. `importBranch()` verifies and fetches it.

## Required behavior

- A pipeline setting `history` with the values `full` and `shallow`. Default `full`, from `factory.defaults.yaml`.
- `full`: all files and all log lines of the run input are as now.
- `shallow`: for each repository in the run (main and each `with` repository in the run):
  - The factory computes the root: `git merge-base --octopus` of the ref commits of the run in the mirror. The refs: the base, the task branch if it exists, the default branch of a story, and for a run that writes a spec or a plan, the commit of the last spec base when it is in the mirror.
  - The depth of each ref is `git rev-list --count <root>..<ref>` + 1.
  - The factory makes a temporary bare repository with `git init --bare` and runs `git fetch --no-tags --depth <depth> file://<mirror> +<ref>:<ref>` for each ref, base first. The ref names are the same as in the mirror, so `setup.sh` fetches the same names as now.
  - The factory packs it to one tar (`in/repo.git.tar`, `in/with/<path>.git.tar`) and removes the temporary folder, also after an error.
  - `setup.sh` unpacks the tar to a temporary folder, fetches the same refs from this folder with `--update-shallow`, then removes the tar and the folder.
  - The prompt tells the agent that the history starts at the root, that `git log` and `git blame` show no older commits, and that it must not run `git fetch --unshallow`.
  - The log line of each checkout is, for example: `main at abc1234, branch factory/1 (new). Shallow from def5678 (37 commits). Size: 4.1 MB.`
- Fallback to the full bundle with a log line (`Full history: <reason>.`) when: there is no common root, or each ref depth is not smaller than `git rev-list --count <ref>`.
- A stored pipeline with no `history` acts as `full`.

## Requirements

- R1. `history` is in the pipeline schema (`apps/factory/src/pipeline/schema.ts`) as `z.enum(['full', 'shallow'])`, in `pipeline` of `factory.defaults.yaml` as `history: full` with a comment that tells the values, in the type of `packages/shared/src/pipeline.ts`, and in the table of the top-level settings of `docs/PIPELINE.md` with the caution about `git describe` and old tags.
- R2. `resolvePipeline()` returns `history: 'full'` for a stored pipeline with no `history`. `LEGACY_PIPELINE` does not change.
- R3. With `full`, or with no stored pipeline, `inputBundle()` gives the same file names and contents as now, and `setup.sh` runs the same commands.
- R4. A new mirror method (for example `shallowRepository(repo, refs, extraCommits)`) returns either `{ kind: 'shallow', tar, root, commits }` or `{ kind: 'full', bundle, reason }`. `commits` is the count of commits in the shallow repository. It runs in `serial(repo)` like `bundle()`.
- R5. The root is the `git merge-base --octopus` of all ref commits and the spec base commit (if it is given and is in the mirror). A spec base that is not in the mirror is ignored.
- R6. The depth of each ref is `git rev-list --count <root>..<ref>` + 1, and the root commit is in the shallow repository from each ref. Test: `git merge-base` of the refs in the shallow repository gives the root.
- R7. The shallow repository is made with `git init --bare` and `git fetch --depth` over a `file://` URL (Git ignores `--depth` for a plain local path). The ref names are the mirror ref names.
- R8. The tar has the files of the bare repository after `git pack-refs --all`. `setup.sh` creates the `refs` and `objects` folders if the tar has no empty folders. The tar is made with `packTar()` of `apps/factory/src/runner/tar.ts`.
- R9. The temporary folder is removed after success and after an error.
- R10. Fallback: no common root, or no ref depth smaller than the full count of that ref, gives the full bundle and the log line `Full history: <reason>.`.
- R11. `prepareRepository()` reads `history` from `resolvePipeline(extra.pipeline)`. For a run that writes a spec or a plan, it gives the last spec base (`baseSha` of the last spec version) to the mirror method.
- R12. `RepositoryInput` and `WithCheckoutInput` tell the kind of the checkout data and, for `shallow`, the root and the commit count. `inputBundle()` writes `in/repo.git.tar` or `in/repo.bundle`, and `in/with/<path>.git.tar` or `in/with/<path>.bundle`. `SCRIPT_INPUTS` has `repo.git.tar`.
- R13. `setup.sh` `checkout()` takes the source path: when `<name>.git.tar` exists, it unpacks it to a temporary folder outside `/work/repo`, fetches with `--update-shallow`, and removes the tar and the folder. Else it uses the bundle as now. This applies to the main repository and to each `with` repository.
- R14. In the container after `setup.sh` with a shallow input: `git merge origin/<base>` in the task branch works, and `git diff origin/<base>...HEAD` shows only the changes of the task.
- R15. A new commit in the shallow checkout: `finish.sh` makes a bundle that `importBranch()` accepts in the full mirror.
- R16. With no task branch: the shallow repository has only the base commits down to the root, and the agent can make the branch and commit.
- R17. With `shallow`, the prompt has a section about the shallow history (a new variable in `apps/factory/src/prompts/vars.ts` and a block in `apps/factory/prompts/common.md`). With `full`, the prompt does not change.
- R18. `describeCheckout()` logs `Shallow from <root short> (<commits> commits). Size: <n> MB.` for `shallow`, and the current text for `full`.
- R19. `docs/DECISIONS.md` has a new decision (2026-11-29) after "Tasks in more than one repository" about the shallow history, the root, and the delivery as a shallow bare repository, with the reasons. `docs/ALTERNATIVES.md` has the rejected approaches: `--depth 1`, `git archive`, a partial clone, a bundle of a shallow clone, `--shallow-since`, `git clone --bare` (it does not keep the `refs/remotes/origin/*` names), and a mirror cache on each runner.
- R20. `pnpm test` passes, including `no-comments.test.ts`.

## Design

```mermaid
flowchart TD
  A[prepareRepository] --> B{history}
  B -- full --> C[mirror.bundle as now]
  B -- shallow --> D[merge-base --octopus of refs and spec base]
  D --> E{root found and smaller?}
  E -- no --> C
  E -- yes --> F[init bare temp repo, fetch each ref with its depth over file URL]
  F --> G[pack-refs, packTar, remove temp folder]
  G --> H[in/repo.git.tar]
  C --> I[in/repo.bundle]
  H --> J[setup.sh: untar, fetch with --update-shallow]
  I --> K[setup.sh: fetch from bundle]
```

- Mirror (`apps/factory/src/git/mirror.ts`): add the method of R4 to `GitMirrorApi` and to the simulated mirror if one exists. Count commits with `git rev-list --count`. Make the temporary folder in the data folder of the mirror, as `bundle()` makes its temporary file. Read the folder files to a `FileBundle` and call `packTar()`.
- `agent-input.ts`: `bundleFor()` selects the method by `history`. For a spec or plan run, get the last spec version from the store to give the spec base. `specBase` in `collectInputs()` does not change.
- `types.ts`: replace `bundle: Uint8Array` with a field that has the kind (for example `checkout: { kind: 'bundle'; data } | { kind: 'shallow'; data; root; commits }`). Update each place that reads `bundle`.
- `setup.sh`: a helper that gives the fetch source and the fetch options for a name. Remove the source after the checkout as now. The `with.tsv` format does not change.
- Prompt: a variable such as `shallowHistory: { root }` from `container-agent.ts` when at least one checkout is shallow, and a text block in `common.md`.
- `finish.sh` and `importBranch()` do not change.

## Tests

- `mirror.test.ts` with real Git repositories:
  - A task branch that started some commits before the base tip: root is the fork point, the shallow repository has the root, and has no older commits.
  - A base with a merge commit after the fork point: the root is in the history of each ref.
  - A story: base, task branch, and default branch.
  - A spec run with a spec base older than the fork point: the root goes down to the spec base. A spec base that is not in the mirror is ignored.
  - No common root (two unrelated histories): the full bundle, with the reason.
  - Depth equal to the full history (a repository with one line of commits from the first commit): the full bundle.
  - The temporary folder is removed after success and after an error.
- `scripts.test.ts`:
  - `setup.sh` with `in/repo.git.tar` and with `in/with/<path>.git.tar`: checkout works, the tar and the temporary folder are removed.
  - In the shallow checkout: `git merge origin/<base>` works, and `git diff origin/<base>...HEAD` shows only the task change.
  - A new commit, `finish.sh`, then `importBranch()` in the full mirror takes the commit.
  - No task branch: the agent can make the branch and commit, and the bundle is accepted.
  - With bundle input: the behavior is as now.
- `resolve-pipeline.test.ts` and `pipeline.test.ts`: a stored pipeline with no `history` gives `full`. The schema accepts `full` and `shallow` and rejects another value.
- Inputs test: with `full`, the file names of `inputBundle()` are as now. With `shallow`, the names end with `.git.tar`.
- Prompt test: the shallow block is present only with `shallow`.
- `describeCheckout()` text for both kinds.

## Out of scope

- A cache of the mirror on each runner.
- A change of `finish.sh`, `importBranch()`, or the PR step.
- A shallow history in the factory mirror.
- Tags in the container (the container gets no tags now).
