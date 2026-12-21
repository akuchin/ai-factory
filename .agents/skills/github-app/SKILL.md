---
name: github-app
description: Make a GitHub App for AI Factory (Contents, Issues, Pull requests - read and write; Checks, Actions, Commit statuses - read; no webhook), install it on a repository, save its App ID and private key (mise.local.toml, compose.override.yaml), and check it. Use when the user asks for a GitHub App, a bot author of the PRs, "ai-factory[bot]", access for the factory without a personal token, or to add a repository to an App. For a fine-grained token, use the skill repo-token.
---

# GitHub App for the factory

A repository of the factory has `app: <name>` or `tokenEnv: <variable>` in `factory.yaml`.
With `app`, the factory gets an installation token for each repository itself. The token is valid for 1 hour.
The PRs come from `<slug>[bot]`. See "GitHub App access" in `docs/DECISIONS.md`.

One private App serves the repositories of one owner. An organization needs its own App.
If the owner already has an App, go to step 3.

The script is `.agents/skills/github-app/scripts/github-app.sh`. Run it from the repository root.

## Steps

1. Tell the user to make the App in the browser. Give these values in one message:
   - Page: `https://github.com/settings/apps/new`. For an organization: `https://github.com/organizations/<org>/settings/apps/new`.
   - **GitHub App name**: a name that is unique on GitHub, for example `<owner>-ai-factory`. The bot is `<name>[bot]`.
   - **Homepage URL**: the URL of the repository.
   - **Callback URL**, **Setup URL**: empty. **Request user authorization (OAuth) during installation**, **Enable Device Flow**: off.
   - **Webhook** → **Active**: off.
   - **Repository permissions**: Contents, Issues, Pull requests — Read and write. Checks, Actions, Commit statuses — Read-only (the factory reads the failed CI checks of a PR). Metadata is Read-only. All other permissions: No access.
   - **Subscribe to events**: none.
   - **Where can this GitHub App be installed?**: **Only on this account**.
   - **Create GitHub App**. Then copy the **App ID** (a number, not the Client ID) and click **Generate a private key**. The browser downloads a `.pem` file.
2. Ask the user for the App ID and the path of the `.pem` file. Do not ask for the key text. Then run:

   ```sh
   .agents/skills/github-app/scripts/github-app.sh save <pem-file> <app-id> [ID_ENV] [KEY_ENV]
   ```

   The defaults are `FACTORY_APP_ID` and `FACTORY_APP_KEY`. Use other names for a second App, for example `ACME_APP_ID` and `ACME_APP_KEY`.
   The script writes the key in base64 to `mise.local.toml` and adds both variables to `compose.override.yaml` (Git ignores it; the script makes it if it does not exist). Then tell the user to delete the `.pem` file. A new key can be made on the page of the App.
3. Tell the user to install the App on the repository: **Install App** → **Install** → **Only select repositories** → the repository.
   For an App that is already installed: **Configure** on the installation, and add the repository.
4. Check:

   ```sh
   .agents/skills/github-app/scripts/github-app.sh check <owner/repo> [ID_ENV] [KEY_ENV]
   ```

   The script reads the variables through `mise exec` if the shell does not have them.
5. Change `factory.yaml`:
   - Add the App to `github.apps` if it is not there: `<name>: { appIdEnv: <ID_ENV>, privateKeyEnv: <KEY_ENV> }`.
   - In the entry of the repository, replace `tokenEnv` with `app: <name>`. A repository has only one of the two.
6. Tell the user to restart the factory with `pnpm run up`. `pnpm restart:factory` does not read new variables. The page "Repositories" shows `app <name>` and the checks of the App.

## Rules

- Never print, log, or echo the key or a token. Never read `mise.local.toml` or `.env` with `cat`, `grep`, or `Read`: they contain secrets.
- Never put the key in a command argument. The script gives it to Python through the environment.
- If `check` reports that the App is not installed, the user did not select the repository in the installation.
- If a permission is not `write`, the user changes the permissions of the App. Then the owner of the installation must accept the new permissions on the installation page.
- For an organization repository, an owner of the organization must make or approve the App. If the organization does not permit Apps, use the skill `repo-token`.
