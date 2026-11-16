#!/bin/sh
# each_with <function>: calls <function> <path> <repo> <base> <tip> <start> for each line of /work/in/with.tsv.
# with.tsv has one line for each "with" repository: path, owner/name, base branch, branch tip or "-", start commit.
# <tip> is empty if the repository has no task branch yet. The function gets no stdin.
each_with() {
  [ -f /work/in/with.tsv ] || return 0
  tab=$(printf '\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    [ "$tip" != "-" ] || tip=""
    "$1" "$path" "$repo" "$base" "$tip" "$start" </dev/null
  done < /work/in/with.tsv
}
