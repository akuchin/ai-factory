# An agent image for the Akamai repositories of your-org:
#   edge-tools      the wrapper: Markdown, Bash, factory/factory.py (Python standard library)
#   edge-terraform  Python 3.12 with uv (pyright, ruff), Terraform ("terraform fmt")
#   edge-workers       Node.js and jest (Node.js is in the base image)
# The versions are the same as in the mise.toml files of these repositories.
# Not in the image: Java and the Akamai CLI for "sbx". They need ~/.edgerc, and the factory has no secrets yet.
# Build: pnpm images
ARG BASE=factory/agent-base:1
ARG UV_VERSION=0.12.21
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM ${BASE}
ARG TARGETARCH
ARG TERRAFORM_VERSION=1.12.0
ARG PYTHON_VERSION=3.12
USER root

RUN apt-get update \
 && apt-get install -y --no-install-recommends shellcheck \
 && rm -rf /var/lib/apt/lists/*

# Terraform: the release archive with a check of its SHA-256 sum.
RUN cd /tmp \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_SHA256SUMS" \
 && grep " terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip\$" "terraform_${TERRAFORM_VERSION}_SHA256SUMS" | sha256sum -c - \
 && unzip -q "terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" terraform -d /usr/local/bin \
 && rm -f /tmp/terraform_*

# uv and a Python that uv manages. The Python is in the image, so "uv run" does not download it in each run.
# The folder belongs to "agent", so uv can add a different Python version if a project changes it.
# The caches are in /cache: the runner keeps them in a volume.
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
