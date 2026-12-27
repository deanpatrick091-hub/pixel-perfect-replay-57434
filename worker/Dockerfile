# Build from the repository root: docker build -f worker/Dockerfile .
FROM node:22-alpine
WORKDIR /app
COPY src/lib/market ./src/lib/market
COPY worker/package.json worker/package-lock.json ./worker/
RUN cd worker && npm ci --omit=dev --no-audit --no-fund
COPY worker/src ./worker/src
COPY worker/tsconfig.json ./worker/tsconfig.json
WORKDIR /app/worker
ENV NODE_ENV=production TSX_DISABLE_CACHE=1
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/index.ts"]
