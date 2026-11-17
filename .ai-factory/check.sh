#!/bin/sh
# The check of the AI Factory repository. See "Dogfooding" in docs/DECISIONS.md.
#
# The factory runs its copy of this file from the default branch, in /work/repo with the task branch.
# A person can also run it from the repository: sh .ai-factory/check.sh
#
# 1. The gate files must be the same as on the default branch.
# 2. The gate tests. This file gives the runner, the config, the files, and the options.
#    It does not use the package.json scripts or a test runner config of the branch.
# 3. The linter, the type check and the normal tests of the repository.
#    A lint warning fails the check too: the code has none, so a new one cannot collect.
set -eu

cd "$(git rev-parse --show-toplevel)"

GATES_DIR=.ai-factory/gates
# Each gate file. A missing file stops the check.
GATES="spec-approval round-limit protected-files blocked stale-approval"
VITEST=apps/factory/node_modules/.bin/vitest
BIOME=node_modules/.bin/biome

echo "== 1. The gate files"
if [ -n "${FACTORY_BASE_SHA:-}" ]; then
  changed=$(git diff --name-only "$FACTORY_BASE_SHA" -- .ai-factory/; git ls-files --others --exclude-standard -- .ai-factory/)
  if [ -n "$changed" ]; then
    echo "The task changed files in .ai-factory/. Only a person changes them, outside the factory:"
    echo "$changed"
    exit 1
  fi
  echo "Same as the default branch ($(echo "$FACTORY_BASE_SHA" | cut -c1-7))."
else
  echo "FACTORY_BASE_SHA is not set (a local run). The comparison with the default branch is skipped."
fi

echo "== 2. The gate tests"
[ -x "$VITEST" ] || { echo "$VITEST does not exist. Run pnpm install."; exit 1; }
files=""
for g in $GATES; do
  f="$GATES_DIR/$g.gate.ts"
  [ -f "$f" ] || { echo "The gate file $f does not exist."; exit 1; }
  files="$files $f"
done
report=$(mktemp)
trap 'rm -f "$report"' EXIT
# shellcheck disable=SC2086
"$VITEST" run \
  --config "$GATES_DIR/vitest.config.mjs" \
  --root . \
  --pool forks \
  --no-file-parallelism \
  --testTimeout 120000 \
  --hookTimeout 180000 \
  --allowOnly false \
  --passWithNoTests false \
  --reporter default \
  --reporter json \
  --outputFile.json "$report" \
  $files

# The runner must report each gate file, and no skipped or failed test.
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const want = process.argv.slice(2);
const ran = r.testResults.map((t) => t.name);
const missing = want.filter((g) => !ran.some((n) => n.endsWith("/" + g + ".gate.ts")));
const problems = [];
if (missing.length) problems.push("gate files that did not run: " + missing.join(", "));
if (r.numFailedTests || r.numPendingTests || r.numTodoTests) problems.push(`failed ${r.numFailedTests}, skipped ${r.numPendingTests}, todo ${r.numTodoTests}`);
if (!r.numPassedTests) problems.push("no gate test passed");
if (problems.length) { console.error("The gate tests are not complete: " + problems.join("; ")); process.exit(1); }
console.log(`Gate tests: ${r.numPassedTests} passed in ${ran.length} files.`);
' "$report" $GATES

echo "== 3. The linter, the type check and the normal tests"
[ -x "$BIOME" ] || { echo "$BIOME does not exist. Run pnpm install."; exit 1; }
"$BIOME" ci --error-on-warnings .
pnpm -r typecheck
pnpm -r test
