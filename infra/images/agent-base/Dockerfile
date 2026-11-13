# The base image of an agent container: Node.js, Git, and Claude Code.
# Project images start FROM this image and add their tools.
# Build: pnpm images
FROM node:24.22.2-bookworm

ARG CLAUDE_CODE_VERSION=2.1.323

# The user "agent" owns the work folder. Claude Code refuses to skip permission checks as root.
RUN usermod -l agent -d /home/agent -m node && groupmod -n agent node \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git jq ripgrep procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force \
 && mkdir -p /work /cache && chown agent:agent /work /cache

ENV DISABLE_AUTOUPDATER=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1

USER agent
WORKDIR /work
# The runner starts the container with this command and runs each step with "docker exec".
CMD ["sleep", "infinity"]
