#!/bin/sh
# Usage: sh .github/scripts/chart-kind-test.sh <image tag>
# The kind cluster must exist, and the images factory:<tag> and mcp:<tag> must be loaded in it.
set -eu
cd "$(git rev-parse --show-toplevel)"

TAG=${1:?image tag}
REGISTRY=${REGISTRY:-ghcr.io/akuchin/ai-factory}
NS=ai-factory
CHART=charts/ai-factory

helm repo add temporal https://go.temporal.io/helm-charts >/dev/null
helm dependency build "$CHART"

ok=0
helm install factory "$CHART" --namespace "$NS" --create-namespace \
  -f "$CHART/ci/default-values.yaml" \
  --set "factory.image.repository=$REGISTRY/factory" --set "factory.image.tag=$TAG" \
  --set "mcp.image.repository=$REGISTRY/mcp" --set "mcp.image.tag=$TAG" \
  --wait --timeout 15m || ok=$?

if [ "$ok" -ne 0 ]; then
  echo "== helm install failed"
  kubectl get pods -n "$NS" -o wide
  kubectl get events -n "$NS" --sort-by=.lastTimestamp | tail -40
  for p in $(kubectl get pods -n "$NS" -o name); do
    echo "== $p"
    kubectl logs -n "$NS" "$p" --all-containers --tail=40 || true
  done
  exit 1
fi

kubectl get pods -n "$NS"

echo "== The factory answers /api/health"
factory=$(kubectl get deploy -n "$NS" -l app.kubernetes.io/name=factory -o name | head -1)
kubectl exec -n "$NS" "$factory" -- node -e \
  "fetch('http://127.0.0.1:8080/api/health').then(async r=>{console.log(r.status, await r.text());process.exit(r.ok?0:1)},e=>{console.error(e);process.exit(1)})"

echo "== The MCP server answers /health"
mcp=$(kubectl get deploy -n "$NS" -l app.kubernetes.io/name=mcp -o name | head -1)
kubectl exec -n "$NS" "$mcp" -- node -e \
  "fetch('http://127.0.0.1:8090/health').then(r=>{console.log(r.status);process.exit(r.ok?0:1)},()=>process.exit(1))"

echo "== PostgreSQL has the three databases"
dbs=$(kubectl exec -n "$NS" ai-factory-postgresql-0 -- sh -c \
  'PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")" psql -U factory -d factory -Atc "select datname from pg_database"')
echo "$dbs"
for db in factory temporal temporal_visibility; do
  echo "$dbs" | grep -qx "$db" || { echo "No database $db"; exit 1; }
done

echo "== Temporal has the namespace default"
admin=$(kubectl get deploy -n "$NS" -o name | grep admintools | head -1)
kubectl exec -n "$NS" "$admin" -- temporal operator namespace describe -n default \
  --address ai-factory-temporal-frontend:7233
