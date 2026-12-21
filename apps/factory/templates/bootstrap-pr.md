This PR adds a start version of `.ai-factory/` for AI Factory. The factory does not merge it.

Before you merge:

- Complete `.ai-factory/check.sh`: add the build, the lint, and the tests. The template fails until you do.
- Examine each value of `.ai-factory/pipeline.yaml`.
- Add `prepare` to `pipeline.yaml` if the project needs a preparation of the workspace (for example to install the dependencies).

The repository check of the factory stays red until you merge this PR: a task reads `.ai-factory/` only from the default branch.
