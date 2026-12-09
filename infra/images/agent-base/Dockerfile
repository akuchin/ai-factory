FROM node:24.22.2-bookworm

ARG CLAUDE_CODE_VERSION=2.1.323
ARG COPILOT_CLI_VERSION=1.0.112
ARG OPENCODE_VERSION=1.19.6

RUN usermod -l agent -d /home/agent -m node && groupmod -n agent node \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git jq ripgrep procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} @github/copilot@${COPILOT_CLI_VERSION} opencode-ai@${OPENCODE_VERSION} \
 && npm cache clean --force \
 && mkdir -p /work /cache && chown agent:agent /work /cache

ARG MERMAID_VERSION=11.17.2
ARG JSDOM_VERSION=30.1.3
ARG MARKDOWN_IT_VERSION=15.0.3
COPY packages/mermaid-check/check.mjs /opt/mermaid-check/check.mjs
RUN cd /opt/mermaid-check \
 && echo '{"type":"module","private":true}' > package.json \
 && npm install --no-audit --no-fund mermaid@${MERMAID_VERSION} jsdom@${JSDOM_VERSION} markdown-it@${MARKDOWN_IT_VERSION} \
 && npm cache clean --force \
 && chmod 755 check.mjs && ln -s /opt/mermaid-check/check.mjs /usr/local/bin/mermaid-check

ENV DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    COPILOT_AUTO_UPDATE=false \
    OPENCODE_DISABLE_AUTOUPDATE=true \
    OPENCODE_DISABLE_LSP_DOWNLOAD=true

USER agent
WORKDIR /work
CMD ["sleep", "infinity"]
