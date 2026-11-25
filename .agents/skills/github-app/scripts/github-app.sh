#!/usr/bin/env bash
#   github-app.sh save <pem-file> <app-id> [ID_ENV] [KEY_ENV]   saves the App ID and the key, adds them to compose.override.yaml
#   github-app.sh check <owner/repo> [ID_ENV] [KEY_ENV]         checks the key, the installation, and a token
#
# The defaults are FACTORY_APP_ID and FACTORY_APP_KEY. The script never prints the key or a token.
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

die() { echo "ERROR: $*" >&2; exit 1; }
cmd="${1:-}"
var_ok() { [[ "$1" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "bad variable name: $1"; }

case "$cmd" in
save)
  pem="${2:-}"; app_id="${3:-}"; id_env="${4:-FACTORY_APP_ID}"; key_env="${5:-FACTORY_APP_KEY}"
  [[ -f "$pem" ]] || die "no key file: $pem"
  [[ "$app_id" =~ ^[0-9]+$ ]] || die "the App ID is a number (General page of the App), not '$app_id'"
  var_ok "$id_env"; var_ok "$key_env"
  openssl pkey -in "$pem" -noout 2>/dev/null || die "$pem is not a private key"
  touch "$MISE"
  grep -q '^\[env\]' "$MISE" || printf '[env]\n' >> "$MISE"
  # The key goes through the environment, not the arguments.
  KEY="$(base64 < "$pem" | tr -d '\n')" APP_ID="$app_id" ID_ENV="$id_env" KEY_ENV="$key_env" python3 - "$MISE" <<'PY'
import os, re, sys
p = sys.argv[1]
s = open(p).read()
for name, value in ((os.environ["ID_ENV"], os.environ["APP_ID"]), (os.environ["KEY_ENV"], os.environ["KEY"])):
    line = f'{name} = "{value}"'
    pat = re.compile(rf'^{re.escape(name)}\s*=.*$', re.M)
    s = pat.sub(lambda _: line, s, count=1) if pat.search(s) else re.sub(r'^\[env\]\n', lambda _: f'[env]\n{line}\n', s, count=1, flags=re.M)
open(p, "w").write(s)
PY
  chmod 600 "$MISE"
  echo "saved:           $id_env and $key_env in mise.local.toml"
  for v in "$id_env" "$key_env"; do
    ensure_override
    if grep -q "^[[:space:]]*${v}:" "$COMPOSE" "$BASE_COMPOSE"; then
      echo "compose files:   $v is already there"
    else
      ENV_NAME="$v" python3 - "$COMPOSE" <<'PY'
import os, sys
p = sys.argv[1]; name = os.environ["ENV_NAME"]
lines = open(p).read().split("\n")
i = next(i for i, l in enumerate(lines) if "GitHub App variables." in l)
indent = lines[i][: len(lines[i]) - len(lines[i].lstrip())]
lines.insert(i + 1, f"{indent}{name}: ${{{name}:-}}")
open(p, "w").write("\n".join(lines))
PY
      echo "compose.override.yaml: added $v"
    fi
  done
  echo "next:            remove $pem, then run: github-app.sh check <owner/repo> $id_env $key_env"
  ;;

check)
  repo="${2:-}"; id_env="${3:-FACTORY_APP_ID}"; key_env="${4:-FACTORY_APP_KEY}"
  [[ "$repo" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "the repository must be <owner>/<repo>, not '$repo'"
  var_ok "$id_env"; var_ok "$key_env"
  if [[ -z "${!id_env:-}" || -z "${!key_env:-}" ]]; then
    [[ -z "${GITHUB_APP_MISE:-}" ]] && command -v mise >/dev/null && cd "$ROOT" && GITHUB_APP_MISE=1 exec mise exec -- "$0" "$@"
    die "$id_env or $key_env is not set"
  fi
  b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
  key="$(mktemp)"; trap 'rm -f "$key"' EXIT
  if [[ "${!key_env}" == *"-----BEGIN"* ]]; then printf '%s\n' "${!key_env}" > "$key"; else printf '%s' "${!key_env}" | base64 -d > "$key"; fi
  now="$(date +%s)"
  h="$(printf '{"alg":"RS256","typ":"JWT"}' | b64url)"
  p="$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' $((now - 60)) $((now + 540)) "${!id_env}" | b64url)"
  jwt="$h.$p.$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -sign "$key" | b64url)"
  api() { curl -sS -H "Authorization: Bearer $1" -H "Accept: application/vnd.github+json" "${@:2}"; }

  app="$(api "$jwt" https://api.github.com/app)"
  slug="$(jq -r '.slug // empty' <<<"$app")"
  [[ -n "$slug" ]] || die "GitHub refused the key: $(jq -r .message <<<"$app"). Check $id_env and $key_env."
  echo "app:             $slug (id $(jq -r .id <<<"$app"), owner $(jq -r .owner.login <<<"$app"))"
  echo "webhook events:  $(jq -r '.events | if length == 0 then "none" else join(", ") end' <<<"$app")"

  inst="$(api "$jwt" "https://api.github.com/repos/$repo/installation")"
  id="$(jq -r '.id // empty' <<<"$inst")"
  [[ -n "$id" ]] || die "$slug is not installed on $repo. Install it: https://github.com/apps/$slug/installations/new"
  echo "installation:    $id ($(jq -r .repository_selection <<<"$inst"))"
  perms="$(jq -c '.permissions' <<<"$inst")"
  echo "permissions:     $perms"
  for k in contents issues pull_requests; do
    [[ "$(jq -r ".permissions.$k // empty" <<<"$inst")" == write ]] || echo "WARNING: $k is not 'write'. Change the App permissions, then accept them in the installation."
  done

  tok="$(api "$jwt" -X POST "https://api.github.com/app/installations/$id/access_tokens" -d "{\"repositories\":[\"${repo#*/}\"]}")"
  t="$(jq -r '.token // empty' <<<"$tok")"
  [[ -n "$t" ]] || die "no installation token: $(jq -r .message <<<"$tok")"
  echo "token:           valid until $(jq -r .expires_at <<<"$tok")"
  echo "token can see:   $(api "$t" https://api.github.com/installation/repositories | jq -r '[.repositories[].full_name] | join(", ")')"
  bot="$(curl -sS "https://api.github.com/users/${slug}%5Bbot%5D")"
  echo "bot user:        $(jq -r .login <<<"$bot") (id $(jq -r .id <<<"$bot"))"
  echo "commit email:    $(jq -r .id <<<"$bot")+$(jq -r .login <<<"$bot")@users.noreply.github.com"
  ;;

*) die "usage: github-app.sh save <pem-file> <app-id> [ID_ENV] [KEY_ENV] | check <owner/repo> [ID_ENV] [KEY_ENV]" ;;
esac
