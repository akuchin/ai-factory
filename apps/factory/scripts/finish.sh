#!/bin/sh
# Commits what the agent left and puts the new commits of the task branch in a bundle, for each repository.
set -eu
# shellcheck source=lib.sh
. /work/in/lib.sh
# collect <folder> <start commit> <bundle>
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
  # The commits must not name a co-author. Remove such lines from the new commits.
  if [ "$tip" != "$2" ] && git log --format=%B "$2..$tip" | grep -qi '^co-authored-by:'; then
    FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter "sed '/^[Cc][Oo]-[Aa][Uu][Tt][Hh][Oo][Rr][Ee][Dd]-[Bb][Yy]:/d'" "$2..refs/heads/$FACTORY_BRANCH" >/dev/null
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
# collect_with <path> <owner/name> <base branch> <branch tip or empty> <start commit>
collect_with() {
  collect "/work/repo/$1" "$5" "/work/out/with/$1.bundle"
}
[ ! -f /work/in/with.tsv ] || mkdir -p /work/out/with
each_with collect_with
collect /work/repo "$FACTORY_START" /work/out/branch.bundle
