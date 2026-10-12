# Equivalente local de los event source mappings de AWS. Solo docker-compose.
FROM node:22-alpine
WORKDIR /app
RUN npm install --no-package-lock --no-save @aws-sdk/client-sqs@3.675.0
COPY tools/local-poller/poller.mjs ./poller.mjs
CMD ["node", "poller.mjs"]
