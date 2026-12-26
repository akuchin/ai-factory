#!/bin/sh
sid_file={{RUN_DIR}}/check.sid

# shellcheck disable=SC2009
alive() {
  ps -o stat= -s "$sid" | grep -qv '^ *Z'
}

stop_session() {
  pkill "-$1" -s "$sid"
  tries=0
  while alive; do
    [ "$tries" -lt 50 ] || return 1
    tries=$((tries + 1))
    sleep 0.1
  done
}

sid=$(cat "$sid_file" 2>/dev/null)
if [ -n "$sid" ] && ! stop_session TERM && ! stop_session KILL; then
  echo "The previous check (session $sid) did not stop. The check does not start." >&2
  exit 1
fi

rm -f /work/out/check.json
mkdir -p /work/out {{RUN_DIR}} || exit 1
# shellcheck disable=SC2016
exec setsid --wait sh -c 'echo $$ > "$1" && cd /work/repo && exec /work/check/check.sh' sh "$sid_file"
