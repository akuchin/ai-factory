#!/usr/bin/env bash
#   repo-token.sh open <owner/repo> [ENV_NAME] [DAYS]   checks the repository and opens the pre-filled form
#   repo-token.sh save <owner/repo> [ENV_NAME]          waits for the token in the clipboard, checks it, saves it
#
# GitHub has no API that makes a fine-grained token. The form gets all values from the URL,
# except the repository: a person selects it and clicks "Generate token".
# The script never prints the token.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
MISE="$ROOT/mise.local.toml"
COMPOSE="$ROOT/compose.override.yaml"
BASE_COMPOSE="$ROOT/compose.yaml"
ensure_override() {
  [ -f "$COMPOSE" ] && return
  printf '%s\n' \
    '# The variables of this installation. Git ignores this file. See compose.override.example.yaml.' \
    'services:' '  factory:' '    environment:' \
    '      # GitHub App variables. Add two lines for each App in github.apps of factory.yaml.' \
    '      # Token variables. Add one line for each tokenEnv in factory.yaml.' >"$COMPOSE"
}
FACTORY="$ROOT/config/factory.yaml"
[[ -f "$FACTORY" ]] || FACTORY="$ROOT/factory.yaml"
WAIT_SECONDS="${WAIT_SECONDS:-300}"

die() { echo "ERROR: $*" >&2; exit 1; }

cmd="${1:-}"; repo="${2:-}"
[[ "$cmd" == open || "$cmd" == save ]] || die "usage: repo-token.sh open|save <owner/repo> [ENV_NAME] [DAYS]"
[[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "the repository must be <owner>/<repo>, not '$repo'"
owner="${repo%%/*}"; name="${repo##*/}"
configured_env() {
  awk -v r="$repo" '
    /^[[:space:]]*-[[:space:]]*repo:/ { cur = $NF; next }
    cur == r && /^[[:space:]]*tokenEnv:/ { print $2; exit }' "$FACTORY" 2>/dev/null || true
}

# The variable name: the argument, else tokenEnv of factory.yaml,
# else from the repository name: catalog-api -> CATALOG_API_GITHUB_TOKEN.
env_name="${3:-$(configured_env)}"
env_name="${env_name:-$(echo "$name" | tr '[:lower:].-' '[:upper:]__')_GITHUB_TOKEN}"
[[ "$env_name" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "bad variable name: $env_name"

case "$cmd" in
open)
  days="${4:-90}"
  [[ "$days" =~ ^([1-9][0-9]?|[12][0-9][0-9]|3[0-5][0-9]|36[0-6]|none)$ ]] || die "DAYS must be 1 to 366 or none"
  command -v gh >/dev/null || die "gh is not installed"

  # The browser must use the same GitHub account as gh.
  account=""
  for a in $(gh auth status --json hosts --jq '.hosts["github.com"][].login' 2>/dev/null); do
    if GH_TOKEN="$(gh auth token --user "$a" 2>/dev/null)" gh api "repos/$repo" --silent 2>/dev/null; then account="$a"; break; fi
  done
  [[ -n "$account" ]] || die "no gh account can see $repo. Check the name, or run: gh auth login"
  perm="$(GH_TOKEN="$(gh auth token --user "$account")" gh api "repos/$repo" --jq '.permissions | if .admin then "admin" elif .maintain then "maintain" elif .push then "write" else "read" end')"

  token_name="factory ${name}"; token_name="${token_name:0:40}"
  desc="AI Factory: ${repo}. Contents, Pull requests, Issues: read and write."
  enc() { jq -rn --arg v "$1" '$v|@uri'; }
  url="https://github.com/settings/personal-access-tokens/new?name=$(enc "$token_name")&description=$(enc "$desc")&target_name=$(enc "$owner")&expires_in=${days}&contents=write&pull_requests=write&issues=write"

  echo "repository:      $repo"
  echo "gh account:      $account (access: $perm)"
  echo "variable:        $env_name"
  cfg="$(configured_env)"
  if [[ -n "$cfg" && "$cfg" != "$env_name" ]]; then echo "WARNING: factory.yaml has tokenEnv: $cfg for $repo. Use ENV_NAME=$cfg."; fi
  [[ "$perm" == read ]] && echo "WARNING: $account can only read $repo. The token cannot get write access."
  echo "expires in:      $days days"
  echo "url:             $url"
  open "$url" 2>/dev/null || true
  ;;

save)
  command -v pbpaste >/dev/null || die "pbpaste is not available (this script is for macOS)"
  echo "Waiting up to ${WAIT_SECONDS}s for a new github_pat_ token in the clipboard..."
  token=""
  # The token never goes to the output.
  api() { curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" -H "Accept: application/vnd.github+json" "https://api.github.com/$1"; }
  # A token that cannot see the repository is not the token of this repository (for example a token of
  # another repository that the user copies at the same time). The script ignores it and waits.
  seen=" "
  for ((i = 0; i < WAIT_SECONDS; i += 2)); do
    c="$(pbpaste 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$c" =~ ^github_pat_[A-Za-z0-9_]{20,}$ && "$seen" != *" ${c: -8} "* ]] && ! grep -qF "$c" "$MISE" 2>/dev/null; then
      token="$c"; seen+="${c: -8} "
      code="$(api "repos/$repo")"
      case "$code" in
        200) break ;;
        404|403) echo "ignored:         a token that cannot see $repo (HTTP $code). Waiting for the next one..." ;;
        *) echo "ignored:         GitHub returned HTTP $code for $repo. Waiting for the next one..." ;;
      esac
      token=""
    fi
    sleep 2
  done
  [[ -n "$token" ]] || die "no token for $repo in the clipboard after ${WAIT_SECONDS}s. Did you select the repository? If $owner needs approval of tokens, wait for the approval and run save again."
  for p in contents/ issues?per_page=1 pulls?per_page=1; do
    c="$(api "repos/$repo/$p")"
    [[ "$c" == 200 || "$c" == 404 ]] || die "no read access to repos/$repo/${p%%\?*} (HTTP $c). Check the permissions of the token."
  done
  others="$(curl -sS -H "Authorization: Bearer $token" "https://api.github.com/user/repos?per_page=100&affiliation=owner,collaborator,organization_member" | jq -r --arg r "$repo" '[.[].full_name | select(. != $r)] | length' 2>/dev/null || echo "?")"
  [[ "$others" == 0 ]] || echo "WARNING: the token can see $others more repositories. Select 'Only select repositories' with only $repo."

  # The token goes through the environment, not the arguments.
  touch "$MISE"
  grep -q '^\[env\]' "$MISE" || printf '[env]\n' >> "$MISE"
  TOKEN="$token" ENV_NAME="$env_name" python3 - "$MISE" <<'PY'
import os, re, sys
p = sys.argv[1]; name = os.environ["ENV_NAME"]; line = f'{name} = "{os.environ["TOKEN"]}"'
s = open(p).read()
pat = re.compile(rf'^{re.escape(name)}\s*=.*$', re.M)
s = pat.sub(line, s, count=1) if pat.search(s) else re.sub(r'^\[env\]\n', f'[env]\n{line}\n', s, count=1, flags=re.M)
open(p, "w").write(s)
PY
  chmod 600 "$MISE"
  echo "saved:           $env_name in mise.local.toml"

  # compose.override.yaml: the factory container gets the variable only from the compose files.
  ensure_override
  if grep -q "^[[:space:]]*${env_name}:" "$COMPOSE" "$BASE_COMPOSE"; then
    echo "compose files:   $env_name is already there"
  else
    ENV_NAME="$env_name" python3 - "$COMPOSE" <<'PY'
import os, sys
p = sys.argv[1]; name = os.environ["ENV_NAME"]
lines = open(p).read().split("\n")
i = next(i for i, l in enumerate(lines) if "Token variables." in l)
j = i + 1
while j < len(lines) and lines[j].strip().endswith("_GITHUB_TOKEN:-}"): j += 1
indent = lines[i][: len(lines[i]) - len(lines[i].lstrip())]
lines.insert(j, f"{indent}{name}: ${{{name}:-}}")
open(p, "w").write("\n".join(lines))
PY
    echo "compose.override.yaml: added $env_name"
  fi

  cfg="$(configured_env)"
  if [[ -z "$cfg" ]]; then echo "factory.yaml:    WARNING: no entry for $repo. Add it with tokenEnv: $env_name"
  elif [[ "$cfg" != "$env_name" ]]; then echo "factory.yaml:    WARNING: tokenEnv is $cfg, not $env_name"
  else echo "factory.yaml:    tokenEnv: $env_name is correct"; fi

  printf '' | pbcopy
  echo "clipboard:       cleared"
  echo "next:            pnpm run up   (restart:factory does not read new variables)"
  ;;
esac
