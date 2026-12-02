ARG BASE=ghcr.io/akuchin/ai-factory/agent-base:1
FROM docker:29.9.2-cli AS docker-cli
FROM ${BASE}

USER root

RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential pkg-config cmake clang \
      libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev libx11-xcb-dev libxcb1-dev \
      libvulkan-dev libfontconfig-dev libfreetype-dev libasound2-dev libssl-dev libzstd-dev \
 && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH \
    CARGO_TARGET_DIR=/cache/cargo-target
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable -c clippy -c rustfmt \
 && mkdir -p /usr/local/cargo/registry /usr/local/cargo/git /cache/cargo-target \
 && chown -R agent:agent /usr/local/cargo /usr/local/rustup /cache

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

USER agent
