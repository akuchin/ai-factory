#!/bin/sh
# SSH tunnel to the dashboard and the Temporal UI of a factory on a server.
#   pnpm tunnel:up | pnpm tunnel:down | pnpm tunnel:status
#   TUNNEL_SSH_HOST=factory@203.0.113.10       the server, or a Host of ~/.ssh/config. Required.
#   TUNNEL_DASHBOARD_PORT=18080                local port of the dashboard
#   TUNNEL_TEMPORAL_PORT=18233                 local port of the Temporal UI
# The local ports are not 8080 and 8233, so a local test factory can run at the same time.
# ssh -f forks, so the script controls the tunnel through a control socket and not a PID.
set -eu
cd "$(dirname "$0")/.."

dir=data/tunnel
socket="$dir/ssh.sock"
log_file="$dir/ssh.log"
dashboard_port=${TUNNEL_DASHBOARD_PORT:-18080}
temporal_port=${TUNNEL_TEMPORAL_PORT:-18233}

ssh_host() {
  [ -n "${TUNNEL_SSH_HOST:-}" ] || { echo "Set TUNNEL_SSH_HOST, for example factory@203.0.113.10" >&2; exit 2; }
  echo "$TUNNEL_SSH_HOST"
}

running() {
  [ -S "$socket" ] && ssh -S "$socket" -O check "$1" >/dev/null 2>&1
}

case "${1:-}" in
  up)
    host=$(ssh_host)
    if running "$host"; then
      echo "The tunnel to $host runs already"
      exit 0
    fi
    mkdir -p "$dir"
    rm -f "$socket"
    if ! ssh -f -N -M -S "$socket" \
      -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
      -L "$dashboard_port:127.0.0.1:8080" -L "$temporal_port:127.0.0.1:8233" \
      -E "$log_file" "$host"; then
      echo "The tunnel did not start. Log: $log_file" >&2
      tail -n 5 "$log_file" >&2
      exit 1
    fi
    echo "Tunnel to $host: dashboard localhost:$dashboard_port, Temporal UI http://localhost:$temporal_port"
    ;;
  down)
    host=$(ssh_host)
    if ! running "$host"; then
      rm -f "$socket"
      echo "The tunnel does not run"
      exit 0
    fi
    ssh -S "$socket" -O exit "$host" 2>/dev/null
    echo "Tunnel stopped"
    ;;
  status)
    host=$(ssh_host)
    if running "$host"; then echo "The tunnel to $host runs"; else echo "The tunnel does not run"; exit 1; fi
    ;;
  *)
    echo "usage: $0 up|down|status" >&2
    exit 2
    ;;
esac
