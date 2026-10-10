# syntax=docker/dockerfile:1
#
# Servicio ai-insights. El contexto de build es la RAÍZ del monorepo:
#   docker build -f services/ai-insights/Dockerfile -t ai-insights .
#
# El artefacto final es un handler Lambda puro (sin servidor HTTP embebido).

# ---------- build ----------
FROM node:22-alpine AS builder
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY services/ai-insights/package.json services/ai-insights/
RUN pnpm install --no-frozen-lockfile --filter @restaurant/ai-insights... --filter @restaurant/contracts

COPY packages/contracts packages/contracts
COPY services/ai-insights services/ai-insights

RUN pnpm --filter @restaurant/contracts build \
 && pnpm --filter @restaurant/ai-insights typecheck \
 && pnpm --filter @restaurant/ai-insights build

# ---------- runtime ----------
FROM public.ecr.aws/lambda/nodejs:22
# El bundle de esbuild es autocontenido: no se copia node_modules.
COPY --from=builder /repo/services/ai-insights/dist/ ${LAMBDA_TASK_ROOT}/

# La API key de Gemini NO viaja en la imagen: se lee de SSM Parameter Store
# (SecureString) usando el nombre que llega en GEMINI_API_KEY_PARAM.
ENV NODE_OPTIONS=--enable-source-maps
CMD ["index.handler"]
