#!/bin/sh
# Usage: pnpm images [agent-node ...]. With no names, it builds the base image first, then all project images.
# Set FACTORY_IMAGE_REGISTRY to use your registry, for example FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory.
set -eu
cd "$(dirname "$0")/../.."

registry=${FACTORY_IMAGE_REGISTRY:-ghcr.io/akuchin/ai-factory}
names=$(echo ${*:-$(cd infra/images && ls -d agent-*)})

build() {
  if [ "$1" = agent-base ]; then
    docker build -f infra/images/agent-base/Dockerfile -t "$registry/agent-base:1" .
  else
    docker build --build-arg "BASE=$registry/agent-base:1" -t "$registry/$1:1" "infra/images/$1"
  fi
}

case " $names " in *" agent-base "*) build agent-base ;; esac
for name in $names; do
  [ "$name" = agent-base ] || build "$name"
done

docker pull docker:29.9.2-dind
