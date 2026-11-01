FROM node:22-alpine AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.20.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN pnpm install --filter "@pacer/api..." --frozen-lockfile

COPY . .
RUN pnpm --filter @pacer/shared build && pnpm --filter @pacer/api build

WORKDIR /app/apps/api
EXPOSE 4000
USER node
CMD ["node", "dist/main.js"]
