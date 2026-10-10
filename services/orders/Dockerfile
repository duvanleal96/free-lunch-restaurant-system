# syntax=docker/dockerfile:1.7
# Imagen del servicio `orders`. Contexto de build = raíz del monorepo:
#   docker build -f services/orders/Dockerfile -t free-lunch/orders .

FROM node:22-alpine AS builder
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/platform/package.json ./packages/platform/
COPY services/orders/package.json ./services/orders/
RUN pnpm install --no-frozen-lockfile --filter @restaurant/orders...

COPY packages ./packages
COPY services/orders ./services/orders
RUN pnpm --filter @restaurant/contracts build \
 && pnpm --filter @restaurant/platform build \
 && pnpm --filter @restaurant/orders build

# Runtime oficial de Lambda: el handler se invoca por el Runtime Interface Client,
# no por un servidor HTTP embebido (requisito del reto).
FROM public.ecr.aws/lambda/nodejs:22
COPY --from=builder /repo/services/orders/dist/ ${LAMBDA_TASK_ROOT}/
# Un solo entrypoint: `index.handler` atiende la Function URL y la cola SQS.
CMD ["index.handler"]
