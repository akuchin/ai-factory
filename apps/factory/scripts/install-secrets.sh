#!/bin/sh
set -eu
i=0
for p in "$@"; do
  install -D -m 600 "/work/in/secrets/$i" "$p"
  i=$((i + 1))
done
rm -rf /work/in/secrets
