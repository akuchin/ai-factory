#!/bin/sh
# The check of this repository for AI Factory.
# The factory runs this script in the repository root after each code run, with the branch of the task.
# It must exit with code 0 only when the change is correct. Any other exit code fails the check.
# Add the commands of your project below, and delete the last two lines of this file:
#   the build, for example: npm run build
#   the lint, for example: npm run lint
#   the tests, for example: npm test
set -eu

cd "$(git rev-parse --show-toplevel)"

echo "The check is not complete: add the build, the lint, and the tests to .ai-factory/check.sh." >&2
exit 1
