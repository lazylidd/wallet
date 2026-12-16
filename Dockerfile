FROM node:24-bookworm-slim AS base
WORKDIR /app

FROM base AS tools
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY prisma.config.ts ./
COPY prisma ./prisma

FROM tools AS migrate
USER node
CMD ["sh", "-ec", "./node_modules/.bin/prisma migrate deploy && node prisma/permissions.mjs"]

FROM tools AS build
RUN npm run generate
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN npm run build

FROM base AS dependencies
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --omit=optional --ignore-scripts --no-fund --no-audit \
    && test ! -d node_modules/prisma

FROM base AS app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
