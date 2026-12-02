# syntax=docker/dockerfile:1
ARG BASE=ghcr.io/akuchin/ai-factory/agent-base:1
ARG UV_VERSION=0.12.21
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM ${BASE}
ARG TARGETARCH
ARG TERRAFORM_VERSION=1.12.0
ARG PYTHON_VERSION=3.12
ARG AKAMAI_CLI_VERSION=2.0.6
USER root

RUN apt-get update \
 && apt-get install -y --no-install-recommends shellcheck openjdk-17-jre-headless netcat-openbsd lsof \
 && rm -rf /var/lib/apt/lists/*

RUN cd /tmp \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_SHA256SUMS" \
 && grep " terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip\$" "terraform_${TERRAFORM_VERSION}_SHA256SUMS" | sha256sum -c - \
 && unzip -q "terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" terraform -d /usr/local/bin \
 && rm -f /tmp/terraform_*

RUN url="https://github.com/akamai/cli/releases/download/v${AKAMAI_CLI_VERSION}/akamai-v${AKAMAI_CLI_VERSION}-linux${TARGETARCH}" \
 && curl -fsSL -o /usr/local/bin/akamai "$url" \
 && echo "$(curl -fsSL "$url.sig" | tr -d '[:space:]')  /usr/local/bin/akamai" | sha256sum -c - \
 && chmod 755 /usr/local/bin/akamai

COPY --from=uv /uv /uvx /usr/local/bin/
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    UV_PYTHON_BIN_DIR=/usr/local/bin \
    UV_CACHE_DIR=/cache/uv \
    UV_LINK_MODE=copy \
    TF_PLUGIN_CACHE_DIR=/cache/terraform-plugins \
    npm_config_cache=/cache/npm
RUN uv python install "${PYTHON_VERSION}" \
 && chown -R agent:agent /opt/uv-python \
 && mkdir -p /cache/uv /cache/terraform-plugins /cache/npm \
 && chown -R agent:agent /cache

USER agent
ENV PATH=/home/agent/.local/bin:$PATH

RUN npm_config_cache=/tmp/npm-build akamai install sandbox property-manager edgeworkers dns \
 && rm -rf /tmp/npm-build /home/agent/.npm

ARG SANDBOX_CLIENT_VERSION=1.7.0
ARG SANDBOX_CLIENT_SHA256=9e1827fcc9b2cb913533ddf66aa3f7658a21c82331a36b1bb7bad42ef24cca57
RUN dir=/home/agent/.akamai-cli/cache/sandbox-cli \
 && zip="sandbox-client-${SANDBOX_CLIENT_VERSION}-RELEASE-default.zip" \
 && mkdir -p "$dir/downloads" "$dir/sandboxes" \
 && curl -fsSL -o "$dir/downloads/$zip" "https://github.com/akamai/sandbox-client/releases/download/${SANDBOX_CLIENT_VERSION}/$zip" \
 && echo "${SANDBOX_CLIENT_SHA256}  $dir/downloads/$zip" | sha256sum -c - \
 && unzip -q "$dir/downloads/$zip" -d "$dir" \
 && test -f "$dir/sandbox-client-${SANDBOX_CLIENT_VERSION}-RELEASE/lib/sandbox-client-${SANDBOX_CLIENT_VERSION}-RELEASE.jar"
