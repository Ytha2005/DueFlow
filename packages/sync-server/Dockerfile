FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY packages/sync-server/package.json packages/sync-server/
RUN npm install --ignore-scripts
COPY packages/core packages/core
COPY packages/ui packages/ui
COPY packages/sync-server packages/sync-server
RUN npm run build:core && npm run build:pwa && npm run build:sync-server

FROM node:22-alpine
WORKDIR /app
COPY --from=builder /app/packages/sync-server/dist ./dist
ENV PORT=4789
ENV HOST=0.0.0.0
ENV DATA_DIR=/data/vaults
VOLUME ["/data/vaults"]
EXPOSE 4789
CMD ["node", "dist/server.js"]
