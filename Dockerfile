FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/tsconfig.json ./packages/core/
COPY packages/core/src ./packages/core/src
COPY packages/mcp/package.json packages/mcp/tsconfig.json ./packages/mcp/
COPY packages/mcp/src ./packages/mcp/src
RUN pnpm install --frozen-lockfile --filter @koff-pointer/core --filter @koff-pointer/mcp \
  && pnpm --filter @koff-pointer/core build \
  && pnpm --filter @koff-pointer/mcp build
ENTRYPOINT ["node", "packages/mcp/dist/server.js"]
