#!/bin/sh
# Runs the prepare script of the project in /work/repo. Then, in each repository:
# - a change of a file that Git tracks stops the run: the preparation must not change the code;
# - the new files that Git does not ignore go to .git/info/exclude, so the commits of the agent do not take them.
set -eu
# shellcheck source=lib.sh
. /work/in/lib.sh
cd /work/repo
# The script is executable: its "#!" line selects the interpreter, for example bash.
/work/in/prepare.sh
# guard <folder>
guard() {
  cd "$1"
  changed=$(git status --porcelain --untracked-files=no)
  if [ -n "$changed" ]; then
    echo "The prepare script changed files that Git tracks in $1. Change the script, for example use a frozen lock file:" >&2
    printf '%s\n' "$changed" >&2
    exit 3
  fi
  new=$(git ls-files --others --exclude-standard --directory)
  if [ -n "$new" ]; then
    printf '%s\n' "$new" | sed 's#^#/#' >> .git/info/exclude
    echo "The commits will not take the new files of the prepare script in $1:"
    printf '%s\n' "$new" | sed 's/^/  /'
  fi
}
# guard_with <path> ...
guard_with() {
  guard "/work/repo/$1"
}
guard /work/repo
each_with guard_with
