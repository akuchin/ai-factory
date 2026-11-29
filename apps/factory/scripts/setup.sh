#!/bin/sh
# The values come from environment variables and from /work/in/with.tsv, not from the script text.
set -eu
# shellcheck source=lib.sh
. /work/in/lib.sh
mkdir -p /work/out
# fetch_refs <ref spec>...: fetches from $source. A shallow source needs --update-shallow.
fetch_refs() {
  if [ -n "$shallow" ]; then git fetch -q --no-tags --update-shallow "$source" "$@"; else git fetch -q --no-tags "$source" "$@"; fi
}
# checkout <folder> <input path without suffix> <base branch> <branch tip or empty> <remote address>
checkout() {
  git init -q "$1"
  cd "$1"
  git config user.name "$FACTORY_GIT_NAME"
  git config user.email "$FACTORY_GIT_EMAIL"
  git remote add origin "$5"
  source="$2.bundle"
  shallow=""
  if [ -f "$2.git.tar" ]; then
    source=$(mktemp -d)
    tar -xf "$2.git.tar" -C "$source"
    mkdir -p "$source/refs" "$source/objects"
    rm -f "$2.git.tar"
    shallow=1
  fi
  if [ -f /work/in/commit-message.json ]; then git config core.hooksPath /work/in/hooks; fi
  if [ -n "$4" ]; then
    fetch_refs "+refs/remotes/origin/$3:refs/remotes/origin/$3" "+refs/heads/$FACTORY_BRANCH:refs/heads/$FACTORY_BRANCH"
    git checkout -q "$FACTORY_BRANCH"
  else
    fetch_refs "+refs/remotes/origin/$3:refs/remotes/origin/$3"
    git checkout -q -b "$FACTORY_BRANCH" "origin/$3"
  fi
  # A story of an epic: the base is the epic branch, and the default branch is also in the bundle.
  if [ "$1" = /work/repo ] && [ -n "${FACTORY_MAIN:-}" ]; then
    fetch_refs "+refs/remotes/origin/$FACTORY_MAIN:refs/remotes/origin/$FACTORY_MAIN"
  fi
  if [ -d "$source" ]; then rm -rf "$source"; else rm -f "$source"; fi
  echo "Repository ready in $1: $(git log -1 --format='%h %s') on $FACTORY_BRANCH"
}
# setup_with <path> <owner/name> <base branch> <branch tip or empty> <start commit>
setup_with() {
  if [ -e "/work/repo/$1" ]; then
    echo "The main repository already has /work/repo/$1. Set another path for $2 in factory.yaml." >&2
    exit 1
  fi
  # The main repository must not take the checkout as its own files.
  echo "/$1/" >> /work/repo/.git/info/exclude
  checkout "/work/repo/$1" "/work/in/with/$1" "$3" "$4" "https://github.com/$2.git"
}
checkout /work/repo /work/in/repo "$FACTORY_BASE" "$FACTORY_BRANCH_TIP" "$FACTORY_REPO_URL"
each_with setup_with
