FROM node:24.22.2-bookworm-slim AS build
RUN npm install -g pnpm@12.18.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/factory/package.json apps/factory/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/mcp/package.json apps/mcp/
COPY packages/shared/package.json packages/shared/
COPY packages/mermaid-check/package.json packages/mermaid-check/
RUN pnpm install --frozen-lockfile --filter @kuca.dev/ai-factory-mcp...

COPY packages/shared packages/shared
COPY apps/mcp apps/mcp
RUN pnpm --filter @kuca.dev/ai-factory-mcp pack --pack-destination /out

FROM node:24.22.2-bookworm-slim
COPY --from=build /out/*.tgz /tmp/mcp.tgz
RUN npm install -g /tmp/mcp.tgz && rm /tmp/mcp.tgz
USER node
ENV MCP_HOST=0.0.0.0
EXPOSE 8090
CMD ["ai-factory-mcp", "--http"]
