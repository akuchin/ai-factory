#!/bin/sh
# HTTPS for the dashboard on this host: Caddy on 80 and 443 -> localhost:8080, for the host of publicUrl in factory.yaml.
#   pnpm caddy:https:start | pnpm caddy:https:stop | pnpm caddy:https:status
# For a factory on a server behind an SSH tunnel (ssh -L 18080:127.0.0.1:8080), while factory.yaml of this host
# is a local test configuration:
#   CADDY_HTTPS_HOST=factory.example.com CADDY_HTTPS_TARGET=localhost:18080 pnpm caddy:https:start
# The host must point to 127.0.0.1 in /etc/hosts. Ports 80 and 443 must be free.
# --internal-certs: without it, Caddy asks Let's Encrypt for a public certificate, and that fails for a local host.
# "caddy reverse-proxy" has no admin endpoint and no background mode, so the script keeps a PID file.
set -eu
cd "$(dirname "$0")/.."

dir=data/caddy
pid_file="$dir/caddy.pid"
log_file="$dir/caddy.log"

running() {
  [ -f "$pid_file" ] && kill -0 "$(cat "$pid_file")" 2>/dev/null
}

public_host() {
  if [ -n "${CADDY_HTTPS_HOST:-}" ]; then
    echo "$CADDY_HTTPS_HOST"
    return
  fi
  file=factory.yaml
  [ -f config/factory.yaml ] && file=config/factory.yaml
  url=$(sed -n 's/^publicUrl:[[:space:]]*//p' "$file" | tr -d "\"' ")
  case "$url" in
    https://*) ;;
    *) echo "publicUrl in factory.yaml must start with https://, now: '$url'" >&2; exit 1 ;;
  esac
  host=${url#https://}
  echo "${host%%/*}"
}

case "${1:-}" in
  start)
    if running; then
      echo "Caddy runs already, PID $(cat "$pid_file")"
      exit 0
    fi
    host=$(public_host)
    target=${CADDY_HTTPS_TARGET:-localhost:8080}
    grep -Eq "^[[:space:]]*127\.0\.0\.1[[:space:]].*\b$host\b" /etc/hosts ||
      echo "warning: /etc/hosts has no '127.0.0.1 $host'" >&2
    mkdir -p "$dir"
    nohup caddy reverse-proxy --from "$host" --to "$target" --internal-certs >"$log_file" 2>&1 &
    echo $! >"$pid_file"
    sleep 2
    if ! running; then
      rm -f "$pid_file"
      echo "Caddy stopped at start. Log: $log_file" >&2
      tail -n 5 "$log_file" >&2
      exit 1
    fi
    echo "https://$host -> $target, PID $(cat "$pid_file"), log $log_file"
    ;;
  stop)
    if ! running; then
      rm -f "$pid_file"
      echo "Caddy does not run"
      exit 0
    fi
    kill "$(cat "$pid_file")"
    rm -f "$pid_file"
    echo "Caddy stopped"
    ;;
  status)
    if running; then echo "Caddy runs, PID $(cat "$pid_file")"; else echo "Caddy does not run"; exit 1; fi
    ;;
  *)
    echo "usage: $0 start|stop|status" >&2
    exit 2
    ;;
esac
