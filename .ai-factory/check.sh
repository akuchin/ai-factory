#!/bin/sh
# A person can also run it from the repository: sh .ai-factory/check.sh
set -eu

cd "$(git rev-parse --show-toplevel)"

GATES_DIR=.ai-factory/gates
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
# Test workers of each package. Many tasks share the CPUs of one runner. Set a larger number on a free machine.
export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-2}"
pnpm -r test

echo "== 4. The diagrams and the documentation site"
node packages/mermaid-check/check.mjs docs/ARCHITECTURE.md
pnpm docs:build

echo "== 5. The Helm chart"
CHART=charts/ai-factory
if [ ! -f "$CHART/Chart.yaml" ]; then
  echo "$CHART does not exist. The step is skipped."
  exit 0
fi
command -v helm >/dev/null || { echo "helm is not installed. Install it from https://helm.sh/docs/intro/install/."; exit 1; }
work=$(mktemp -d)
trap 'rm -f "$report"; rm -rf "$work"' EXIT
export HELM_CONFIG_HOME="$work/config" HELM_CACHE_HOME="$work/cache" HELM_DATA_HOME="$work/data"
cp -R "$CHART" "$work/chart"
n=0
for url in $(sed -n 's/^[[:space:]]*repository:[[:space:]]*["'\'']\{0,1\}\(https\{0,1\}:\/\/[^"'\'' ]*\).*/\1/p' "$CHART/Chart.yaml" | sort -u); do
  n=$((n + 1))
  helm repo add "dep$n" "$url" >/dev/null
done
helm dependency build "$work/chart"
helm lint "$work/chart"
values=$(ls "$CHART"/ci/*-values.yaml 2>/dev/null || true)
[ -n "$values" ] || { echo "No file $CHART/ci/*-values.yaml. Add one for each install case."; exit 1; }
for v in $values; do
  echo "helm template with $v"
  helm lint "$work/chart" -f "$v"
  helm template factory "$work/chart" -f "$v" >/dev/null
done
