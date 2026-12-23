#!/bin/sh
# Usage: pnpm images
# Set FACTORY_IMAGE_REGISTRY to use your registry, for example FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory.
set -eu
cd "$(dirname "$0")/../.."

registry=${FACTORY_IMAGE_REGISTRY:-ghcr.io/akuchin/ai-factory}
docker build -f infra/images/ai-factory-base/Dockerfile -t "$registry/ai-factory-base:1" .

docker pull docker:29.9.2-dind
