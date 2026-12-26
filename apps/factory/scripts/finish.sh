#!/bin/sh
set -eu
if [ -e /work/run/finished ]; then
  echo "The commits of this workspace are collected already."
  exit 0
fi
# shellcheck source=lib.sh
. /work/in/lib.sh
collect() {
  if [ ! -d "$1/.git" ]; then
    echo "The checkout $1 does not exist any more." >&2
    return 1
  fi
  cd "$1"
  git add -A
  if ! git diff --cached --quiet; then
    git commit -q -m "Add the changes that the agent did not commit"
    echo "Committed the changes that the agent left in $1."
  fi
  tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
  base="refs/remotes/origin/$4"
  main="$base"
  if [ "$1" = /work/repo ] && [ -n "${FACTORY_MAIN:-}" ]; then
    main="refs/remotes/origin/$FACTORY_MAIN"
  fi
  if [ "$tip" != "$2" ] && git log --format=%B "$2..$tip" "^$base" "^$main" | grep -qi '^co-authored-by:'; then
    FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter "sed '/^[Cc][Oo]-[Aa][Uu][Tt][Hh][Oo][Rr][Ee][Dd]-[Bb][Yy]:/d'" -- "$2..refs/heads/$FACTORY_BRANCH" "^$base" "^$main" >/dev/null
    echo "Removed co-author lines from the commit messages in $1."
    tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
  fi
  if [ "$tip" = "$2" ]; then
    echo "No new commits on $FACTORY_BRANCH in $1."
    return 0
  fi
  git bundle create -q "$3" "refs/heads/$FACTORY_BRANCH" "^$2"
  echo "New commits on $FACTORY_BRANCH in $1:"
  git log --format='%h %s' "$2..$tip"
}
collect_with() {
  collect "/work/repo/$1" "$5" "/work/out/with/$1.bundle" "$3"
}
[ ! -f /work/in/with.tsv ] || mkdir -p /work/out/with
each_with collect_with
collect /work/repo "$FACTORY_START" /work/out/branch.bundle "$FACTORY_BASE"
mkdir -p /work/run
: > /work/run/finished
