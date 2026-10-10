# syntax=docker/dockerfile:1.7
# Imagen del servicio `warehouse`. Contexto de build = raíz del monorepo:
#   docker build -f services/warehouse/Dockerfile -t free-lunch/warehouse .

FROM node:22-alpine AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/platform/package.json ./packages/platform/
COPY services/warehouse/package.json ./services/warehouse/
RUN pnpm install --no-frozen-lockfile --filter @restaurant/warehouse...

COPY packages ./packages
COPY services/warehouse ./services/warehouse
RUN pnpm --filter @restaurant/contracts build \
 && pnpm --filter @restaurant/platform build \
 && pnpm --filter @restaurant/warehouse build

# Runtime oficial de Lambda: el handler se invoca por el Runtime Interface Client,
# no por un servidor HTTP embebido (requisito del reto).
FROM public.ecr.aws/lambda/nodejs:22
COPY --from=builder /repo/services/warehouse/dist/ ${LAMBDA_TASK_ROOT}/
# `warehouse` solo se alcanza por eventos. El mismo handler atiende la semilla
# cuando se le invoca con `{ "action": "seed" }` (RN-01).
CMD ["index.handler"]
