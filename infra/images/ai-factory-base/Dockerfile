# syntax=docker/dockerfile:1
FROM jdxcode/mise:2026.12.10 AS mise

FROM node:24.22.2-bookworm-slim AS mermaid
WORKDIR /opt/mermaid-check
COPY packages/mermaid-check/package.json packages/mermaid-check/check.mjs ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM debian:bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git jq lsof netcat-openbsd poppler-utils procps ripgrep unzip xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 1000 agent \
 && mkdir -p /work /cache /opt/mise && chown agent:agent /work /cache /opt/mise

COPY --from=mise /usr/local/bin/mise /usr/local/bin/mise
COPY --from=mermaid /usr/local/bin/node /usr/local/bin/node
COPY --from=mermaid /opt/mermaid-check /opt/mermaid-check
RUN chmod 755 /opt/mermaid-check/check.mjs \
 && ln -s /opt/mermaid-check/check.mjs /usr/local/bin/mermaid-check \
 && mise --version && node --version

ENV MISE_DATA_DIR=/opt/mise \
    MISE_CACHE_DIR=/opt/mise/cache \
    MISE_YES=1 \
    DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    COPILOT_AUTO_UPDATE=false \
    OPENCODE_DISABLE_AUTOUPDATE=true \
    OPENCODE_DISABLE_LSP_DOWNLOAD=true

USER agent
ENV PATH=/home/agent/.local/bin:$PATH
WORKDIR /work
CMD ["sleep", "infinity"]
