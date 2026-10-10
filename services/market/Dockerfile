# syntax=docker/dockerfile:1.7
# Imagen del servicio `market`. Contexto de build = raíz del monorepo:
#   docker build -f services/market/Dockerfile -t free-lunch/market .

FROM node:22-alpine AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/platform/package.json ./packages/platform/
COPY services/market/package.json ./services/market/
RUN pnpm install --no-frozen-lockfile --filter @restaurant/market...

COPY packages ./packages
COPY services/market ./services/market
RUN pnpm --filter @restaurant/contracts build \
 && pnpm --filter @restaurant/platform build \
 && pnpm --filter @restaurant/market build

# Runtime oficial de Lambda: el handler se invoca por el Runtime Interface Client,
# no por un servidor HTTP embebido (requisito del reto).
FROM public.ecr.aws/lambda/nodejs:22
COPY --from=builder /repo/services/market/dist/ ${LAMBDA_TASK_ROOT}/
# `market` solo se alcanza por eventos (ARCHITECTURE.md §2).
CMD ["index.handler"]
