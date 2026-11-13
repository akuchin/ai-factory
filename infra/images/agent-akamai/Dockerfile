# syntax=docker/dockerfile:1
# An agent image for the Akamai repositories of your-org:
#   edge-tools      the wrapper: Markdown, Bash, factory/factory.py (Python standard library)
#   edge-terraform  Python 3.12 with uv (pyright, ruff), Terraform ("terraform fmt")
#   edge-workers       Node.js and jest (Node.js is in the base image)
#   edge-sandboxes  sbx: Java 17, the Akamai CLI and its packages
# The versions are the same as in the mise.toml files of these repositories.
#
# The image contains the workspace in /opt/akamai. install.sh of the wrapper makes it, as on the machine of
# an engineer. The task repository is in /work/repo. AKAMAI_TF_REPO or AKAMAI_EW_REPO points sbx to it.
# The other checkout is the copy of the default branch from the time of the build.
#
# The image contains no secrets. ~/.edgerc comes from the factory at the start of a run.
# Build: pnpm images. The build needs the variable AKAMAI_TOOLS_GITHUB_TOKEN (read access to the four repositories):
#   docker build --secret id=github_token,env=AKAMAI_TOOLS_GITHUB_TOKEN -t factory/agent-akamai:1 infra/images/agent-akamai
ARG BASE=factory/agent-base:1
ARG UV_VERSION=0.12.21
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM ${BASE}
ARG TARGETARCH
ARG TERRAFORM_VERSION=1.12.0
ARG PYTHON_VERSION=3.12
ARG AKAMAI_CLI_VERSION=2.0.6
USER root

# Java for the Akamai Sandbox client. netcat: sbx checks the ports of the sandbox client and the echo origin.
RUN apt-get update \
 && apt-get install -y --no-install-recommends shellcheck openjdk-17-jre-headless netcat-openbsd \
 && rm -rf /var/lib/apt/lists/*

# Terraform: the release archive with a check of its SHA-256 sum.
RUN cd /tmp \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" \
 && curl -fsSLO "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_SHA256SUMS" \
 && grep " terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip\$" "terraform_${TERRAFORM_VERSION}_SHA256SUMS" | sha256sum -c - \
 && unzip -q "terraform_${TERRAFORM_VERSION}_linux_${TARGETARCH}.zip" terraform -d /usr/local/bin \
 && rm -f /tmp/terraform_*

# The Akamai CLI: the release binary. The .sig file of the release contains its SHA-256 sum.
RUN url="https://github.com/akamai/cli/releases/download/v${AKAMAI_CLI_VERSION}/akamai-v${AKAMAI_CLI_VERSION}-linux${TARGETARCH}" \
 && curl -fsSL -o /usr/local/bin/akamai "$url" \
 && echo "$(curl -fsSL "$url.sig" | tr -d '[:space:]')  /usr/local/bin/akamai" | sha256sum -c - \
 && chmod 755 /usr/local/bin/akamai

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
 && mkdir -p /cache/uv /cache/terraform-plugins /cache/npm /opt/akamai \
 && chown -R agent:agent /cache /opt/akamai

USER agent
ENV PATH=/home/agent/.local/bin:$PATH \
    UV_TOOL_DIR=/home/agent/.local/share/uv/tools

# The workspace: install.sh of the wrapper clones the checkouts, installs the Akamai CLI packages and sbx.
# "akamai sandbox install" adds the Sandbox Client (a public GitHub release). Without it, each run downloads it.
# The repositories use SSH addresses. Only during this step, Git changes them to HTTPS with the token.
# The token is only in the environment of this step: not in a layer, not in .git/config.
# Change WORKSPACE_REV to get the new state of the default branches ("pnpm images" sets the date).
ARG WORKSPACE_REV=0
RUN --mount=type=secret,id=github_token,env=GITHUB_TOKEN,required=true \
    export GIT_CONFIG_COUNT=1 \
           GIT_CONFIG_KEY_0="url.https://x-access-token:${GITHUB_TOKEN}@github.com/.insteadOf" \
           GIT_CONFIG_VALUE_0="git@github.com:" \
 && echo "workspace revision ${WORKSPACE_REV}" \
 && git clone -q git@github.com:your-org/edge-tools.git /opt/akamai \
 && UV_CACHE_DIR=/tmp/uv-build npm_config_cache=/tmp/npm-build /opt/akamai/install.sh \
 && rm -rf /tmp/uv-build /tmp/npm-build \
 && akamai sandbox install \
 && mkdir -p /home/agent/.claude/skills \
 && ln -s /opt/akamai/edge-sandboxes/.agents/skills/akamai-sandbox /home/agent/.claude/skills/akamai-sandbox \
 && ! grep -rqs "x-access-token" /opt/akamai/.git/config /opt/akamai/*/.git/config
