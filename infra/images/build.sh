#!/bin/sh
# Builds the agent images on this machine, for its own platform, with the names of the registry.
# Usage: pnpm images [agent-node ...]. With no names, it builds the base image first, then all project images.
# Set FACTORY_IMAGE_REGISTRY to use your registry, for example FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory.
# The workflow .github/workflows/images.yml builds the same images for the registry.
set -eu
cd "$(dirname "$0")/../.."

registry=${FACTORY_IMAGE_REGISTRY:-ghcr.io/akuchin/ai-factory}
# "echo" makes one line: the "case" below looks for " agent-base ".
names=$(echo ${*:-$(cd infra/images && ls -d agent-*)})

build() {
  if [ "$1" = agent-base ]; then
    # The build context is the repository root, for packages/mermaid-check.
    docker build -f infra/images/agent-base/Dockerfile -t "$registry/agent-base:1" .
  else
    docker build --build-arg "BASE=$registry/agent-base:1" -t "$registry/$1:1" "infra/images/$1"
  fi
}

case " $names " in *" agent-base "*) build agent-base ;; esac
for name in $names; do
  [ "$name" = agent-base ] || build "$name"
done

# The Docker daemon of a run ("docker: true"). The version is DIND_IMAGE in apps/factory/src/runner/docker.ts.
docker pull docker:29.9.2-dind
