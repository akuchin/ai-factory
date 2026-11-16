# An agent image for Node.js projects with pnpm, for example akuchin/ai-factory.
# Build: pnpm images
ARG BASE=factory/agent-base:1
FROM ${BASE}

# The pnpm version of "packageManager" in ai-factory.
ARG PNPM_VERSION=12.18.0
USER root

# shellcheck: the tests of the factory run it on the container scripts.
RUN apt-get update && apt-get install -y --no-install-recommends shellcheck && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force

# The pnpm store is in /cache: the runner keeps it in a volume.
ENV npm_config_store_dir=/cache/pnpm-store
RUN mkdir -p /cache/pnpm-store && chown -R agent:agent /cache

USER agent
