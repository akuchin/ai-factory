FROM node:24.22.2-bookworm-slim AS build
RUN npm install -g pnpm@12.18.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/factory/package.json apps/factory/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/mcp/package.json apps/mcp/
COPY packages/shared/package.json packages/shared/
COPY packages/mermaid-check/package.json packages/mermaid-check/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @ai-factory/dashboard build

FROM node:24.22.2-bookworm-slim
COPY --from=docker:29.8.2-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:29.8.2-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
RUN docker buildx version
RUN npm install -g pnpm@12.18.0 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git openssh-client \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/factory/package.json apps/factory/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/mcp/package.json apps/mcp/
COPY packages/shared/package.json packages/shared/
COPY packages/mermaid-check/package.json packages/mermaid-check/
RUN pnpm install --frozen-lockfile --prod --filter @ai-factory/factory...

COPY . .
COPY --from=build /app/apps/dashboard/dist apps/dashboard/dist

WORKDIR /app/apps/factory
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/main.ts"]
