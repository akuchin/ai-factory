#!/bin/sh
each_with() {
  [ -f /work/in/with.tsv ] || return 0
  tab=$(printf '\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    [ "$tip" != "-" ] || tip=""
    "$1" "$path" "$repo" "$base" "$tip" "$start" </dev/null
  done < /work/in/with.tsv
}
