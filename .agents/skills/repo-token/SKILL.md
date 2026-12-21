---
name: repo-token
description: Make a fine-grained GitHub token for one repository of AI Factory (Contents, Pull requests, Issues - read and write; Checks, Actions, Commit statuses - read) and connect it to the factory (mise.local.toml, compose.override.yaml, check of factory.yaml). Use when the user gives a GitHub repository and asks for a token, a PAT, access for the factory, or "add a repository to the factory".
---

# Token for a factory repository

A GitHub App is the first choice: see the skill `github-app`. Use a token when the owner of the repository does not permit an App.

GitHub has no API that makes a fine-grained personal access token. `gh` cannot make one.
This skill opens the GitHub form with all values filled from the URL: the name, the description,
the owner, the expiry, and the permissions Contents, Pull requests, Issues (read and write) and Checks, Actions, Commit statuses (read).
The user does only two things in the browser:

1. **Repository access** → **Only select repositories** → select the repository. The URL cannot fill this field.
2. **Generate token** → copy the token.

The script takes the token from the clipboard, checks it, saves it, and clears the clipboard.
It adds the variable to `compose.override.yaml`. Git ignores this file, and the script makes it if it does not exist.

## Steps

The script is `.agents/skills/repo-token/scripts/repo-token.sh`. Run it from the repository root.

1. The variable name: the script takes `tokenEnv` from `factory.yaml` if the repository is there.
   Else the default is `<REPO>_GITHUB_TOKEN`. A repository with `app` in `factory.yaml` needs no token. Give `ENV_NAME` only for a different name.
2. Open the form:

   ```sh
   .agents/skills/repo-token/scripts/repo-token.sh open <owner/repo> [ENV_NAME] [DAYS]
   ```

   `DAYS` is 1 to 366 or `none`. The default is 90. An organization can permit less.
   The script tells which `gh` account can see the repository. Tell the user to use the same GitHub account in the browser.
   Show the URL to the user, in case the browser did not open.
3. Tell the user, in one message: select the repository, click **Generate token**, copy the token.
   Do not ask the user to paste the token in the chat.
4. Right after step 3, without waiting for an answer, run `save` with a Bash timeout of 330000 ms. It waits up to 300 s for the clipboard:

   ```sh
   .agents/skills/repo-token/scripts/repo-token.sh save <owner/repo> [ENV_NAME]
   ```

5. Report the output of the script. If `factory.yaml` has no entry for the repository, offer to add it.
   Tell the user to restart the factory with `pnpm run up`. `pnpm restart:factory` does not read new variables.

## Rules

- Never print, log, or echo the token. Never read `mise.local.toml` or `.env` with `cat`, `grep`, or `Read`: they contain tokens.
- Never put the token in a command argument. The script gives it to Python through the environment.
- If `save` reports HTTP 403 or 404: the user did not select the repository, or the organization must approve the token.
  For an approval, tell the user to wait for the approval and run `save` again.
- If the script warns that the token can see more repositories, tell the user to change the token to **Only select repositories**.
- A token with no expiry (`none`) only if the user asks for it.
