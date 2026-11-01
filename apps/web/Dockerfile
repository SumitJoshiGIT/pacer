FROM node:22-alpine AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.20.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN pnpm install --frozen-lockfile

COPY . .

# Read at build time: NEXT_PUBLIC_* is inlined into the browser bundle, and
# next.config.ts serializes rewrites() into the build output, so setting any of
# these at container start has no effect.
ARG API_ORIGIN=http://api:4000
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG NEXT_PUBLIC_RAZORPAY_KEY_ID=
ENV API_ORIGIN=$API_ORIGIN NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_RAZORPAY_KEY_ID=$NEXT_PUBLIC_RAZORPAY_KEY_ID

RUN pnpm --filter @pacer/web build

WORKDIR /app/apps/web
EXPOSE 3000
USER node
CMD ["node_modules/.bin/next", "start"]
