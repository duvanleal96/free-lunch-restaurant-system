# Pasarela de DESARROLLO: traduce REST -> protocolo de invocación de Lambda.
# Solo se usa en docker-compose; en AWS esa función la cumplen las Function URLs.
FROM node:22-alpine
WORKDIR /app
COPY tools/local-gateway/server.mjs ./server.mjs
EXPOSE 3000
CMD ["node", "server.mjs"]
