#!/usr/bin/env bash
set -euo pipefail

# Set ARCHIFY to the bin folder of Archify if it is not in ~/.claude/skills/archify/bin.
ARCHIFY="${ARCHIFY:-$HOME/.claude/skills/archify/bin}"

cd "$(dirname "$0")/.."

if [ ! -f "$ARCHIFY/archify.mjs" ]; then
  echo "Archify not found in $ARCHIFY. Set ARCHIFY to its bin folder." >&2
  exit 1
fi

for src in diagrams/*.{workflow,architecture}.json; do
  [ -f "$src" ] || continue
  name=$(basename "$src" | cut -d. -f1)
  type=$(basename "$src" | cut -d. -f2)
  node "$ARCHIFY/archify.mjs" finalize "$type" "$src" "public/arch/$name.html" --quality showcase
  if [ -f "diagrams/$name.reroute.json" ]; then
    node scripts/reroute.mjs "diagrams/$name.reroute.json" "public/arch/$name.html"
    rm -f "public/arch/$name.delivery.json"
    node "$ARCHIFY/archify.mjs" check "public/arch/$name.html"
  fi
  rm -f "public/arch/$name.svg" "public/arch/$name.dark.svg"
  node "$ARCHIFY/export-svg.mjs" "public/arch/$name.html" "public/arch/$name.svg" light
  node "$ARCHIFY/export-svg.mjs" "public/arch/$name.html" "public/arch/$name.dark.svg" dark
done

rm -f public/arch/*.finalize.json public/arch/*.finalize-summary.json public/arch/*.browser-check.json public/arch/*.delivery.json
node scripts/stack-nodes.mjs public/arch/runtime.svg public/arch/runtime.dark.svg public/arch/runtime.html -- runner container
node scripts/recolor.mjs public/arch/*.svg public/arch/*.html
