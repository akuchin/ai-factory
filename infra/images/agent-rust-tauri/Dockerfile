# An agent image for Rust and Tauri projects with a pnpm front end, for example akuchin/kknow.
# Build: pnpm images
ARG BASE=factory/agent-base:1
FROM ${BASE}

ARG PNPM_VERSION=12.18.0
# The version of @playwright/test in kknow. Its UI smoke tests ("pnpm ui:e2e") run in this Chromium.
ARG PLAYWRIGHT_VERSION=1.64.1
USER root

# The system libraries of Tauri on Linux. The list is the same as in the CI of kknow.
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential pkg-config \
      libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libdbus-1-dev libssl-dev \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force

# The Rust toolchain is in /usr/local. The caches are in /cache: the runner keeps them in a volume.
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH \
    CARGO_TARGET_DIR=/cache/cargo-target \
    npm_config_store_dir=/cache/pnpm-store
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable -c clippy -c rustfmt \
 && chown -R agent:agent /usr/local/cargo /usr/local/rustup \
 && mkdir -p /usr/local/cargo/registry /cache/cargo-target /cache/pnpm-store \
 && chown -R agent:agent /usr/local/cargo/registry /cache

# Chromium and its system libraries for the UI smoke tests. The folder belongs to "agent",
# so the agent can install a different browser version if the project changes Playwright.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
 && chown -R agent:agent /ms-playwright \
 && rm -rf /var/lib/apt/lists/* /root/.npm

USER agent
