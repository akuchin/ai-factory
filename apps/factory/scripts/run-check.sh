#!/bin/sh
rm -f /work/out/check.json
mkdir -p /work/out
cd /work/repo && exec /work/check/check.sh
