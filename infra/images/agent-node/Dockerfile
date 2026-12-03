ARG BASE=ghcr.io/akuchin/ai-factory/agent-base:1
FROM ${BASE}

ARG PNPM_VERSION=12.18.0
USER root

RUN apt-get update && apt-get install -y --no-install-recommends shellcheck && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force

ARG HELM_VERSION=4.3.2
ARG HELM_SHA256_AMD64=d1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983
ARG HELM_SHA256_ARM64=df31cb61680ef728f82c770e5280dd565617bee6b039d37e85c677288be4bbb0
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) sum=${HELM_SHA256_AMD64}; arch=amd64 ;; \
      arm64) sum=${HELM_SHA256_ARM64}; arch=arm64 ;; \
      *) echo "No helm for this architecture"; exit 1 ;; \
    esac; \
    file=helm-v${HELM_VERSION}-linux-${arch}.tar.gz; \
    curl -fsSL -o /tmp/$file https://get.helm.sh/$file; \
    echo "$sum  /tmp/$file" | sha256sum -c -; \
    tar -xzf /tmp/$file -C /tmp linux-${arch}/helm; \
    install -m 0755 /tmp/linux-${arch}/helm /usr/local/bin/helm; \
    rm -rf /tmp/$file /tmp/linux-${arch}; \
    helm version

ENV npm_config_store_dir=/cache/pnpm-store
RUN mkdir -p /cache/pnpm-store && chown -R agent:agent /cache

USER agent
