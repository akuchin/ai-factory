#!/bin/sh
# Creates the namespace if it does not exist.
set -eu
NS="${DEFAULT_NAMESPACE:-default}"
ADDR="${TEMPORAL_ADDRESS:-temporal:7233}"
i=0
until temporal operator cluster health --address "$ADDR" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -ge 60 ] && { echo "Temporal is not healthy"; exit 1; }
  sleep 2
done
if temporal operator namespace describe -n "$NS" --address "$ADDR" >/dev/null 2>&1; then
  echo "Namespace $NS exists"
else
  temporal operator namespace create -n "$NS" --retention 30d --address "$ADDR"
  echo "Namespace $NS created"
fi
