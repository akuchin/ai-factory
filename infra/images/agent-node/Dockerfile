ARG BASE=ghcr.io/akuchin/ai-factory/agent-base:1
FROM ${BASE}

ARG PNPM_VERSION=12.18.0
USER root

RUN apt-get update && apt-get install -y --no-install-recommends shellcheck && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force

ENV npm_config_store_dir=/cache/pnpm-store
RUN mkdir -p /cache/pnpm-store && chown -R agent:agent /cache

USER agent
