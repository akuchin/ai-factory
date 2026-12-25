#!/bin/sh
# Usage: pnpm images        (ai-factory-base)
#        pnpm images web    (ai-factory-base and ai-factory-web)
# Set FACTORY_IMAGE_REGISTRY to use your registry, for example FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory.
set -eu
cd "$(dirname "$0")/../.."

registry=${FACTORY_IMAGE_REGISTRY:-ghcr.io/akuchin/ai-factory}
docker build -f infra/images/ai-factory-base/Dockerfile -t "$registry/ai-factory-base:1" .
if [ "${1:-}" = web ]; then
  docker build -f infra/images/ai-factory-web/Dockerfile --build-arg "BASE_IMAGE=$registry/ai-factory-base:1" -t "$registry/ai-factory-web:1" infra/images/ai-factory-web
fi

docker pull docker:29.9.2-dind
