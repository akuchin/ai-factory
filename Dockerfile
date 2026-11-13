# The factory image: the server, the Temporal worker, and the built dashboard.
# It contains git (for the repository mirrors) and the docker command (for the Docker runner).
FROM node:24.22.2-bookworm-slim
COPY --from=docker:29.8.2-cli /usr/local/bin/docker /usr/local/bin/docker
RUN npm install -g pnpm@12.18.0 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git openssh-client \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/factory/package.json apps/factory/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/shared/package.json packages/shared/
COPY packages/mermaid-check/package.json packages/mermaid-check/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @ai-factory/dashboard build

WORKDIR /app/apps/factory
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/main.ts"]
