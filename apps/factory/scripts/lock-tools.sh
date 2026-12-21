#!/bin/sh
set -eu
mkdir -p {{TOOLS_PROJECT}}
cd {{TOOLS_PROJECT}}
printf "%s" "$FACTORY_TOOLS" > mise.toml
# shellcheck disable=SC2086
mise lock --platform linux-x64,linux-arm64 $FACTORY_LOCK_FLAGS >&2
cat mise.lock
