# Bulldozer Mother Core — Production Dockerfile
# Multi-stage build: builder → production
# Node.js 24, ESM bundle via esbuild, zero runtime framework dependencies.
# Mother Core remains frozen and approval-gated. No autonomous execution.

# ---------------------------------------------------------------------------
# Stage 1: builder
# ---------------------------------------------------------------------------
FROM node:24-alpine AS builder

WORKDIR /app

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy workspace manifests and lockfile first (layer cache)
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY tsconfig.base.json tsconfig.json ./

# Copy api-server package manifest only
COPY artifacts/api-server/package.json ./artifacts/api-server/
COPY artifacts/api-server/tsconfig.json ./artifacts/api-server/
COPY artifacts/api-server/build.mjs ./artifacts/api-server/

# Install dependencies (frozen lockfile — no surprise updates)
RUN pnpm install --frozen-lockfile

# Copy full source
COPY artifacts/api-server/src ./artifacts/api-server/src

# Build ESM bundle
WORKDIR /app/artifacts/api-server
RUN node ./build.mjs

# ---------------------------------------------------------------------------
# Stage 2: production
# ---------------------------------------------------------------------------
FROM node:24-alpine AS production

LABEL org.opencontainers.image.title="Bulldozer Mother Core"
LABEL org.opencontainers.image.description="Cloud-first production nucleus API server"
LABEL org.opencontainers.image.version="1.0.0"

# Non-root user for runtime security
RUN addgroup -S bulldozer && adduser -S bulldozer -G bulldozer

WORKDIR /app

# Copy only the built bundle from builder stage
COPY --from=builder /app/artifacts/api-server/dist ./dist

# Create storage directories with correct ownership
# Storage layout: snapshots / runtime-snapshots / runtime-state / tasks / store
RUN mkdir -p \
      storage/snapshots \
      storage/runtime-snapshots/active \
      storage/runtime-snapshots/archived \
      storage/runtime-state \
      storage/tasks \
      storage/store \
    && chown -R bulldozer:bulldozer /app

USER bulldozer

# Default port — override via PORT env var or docker-compose
EXPOSE 8080

ENV NODE_ENV=production
ENV PORT=8080

# Health check — hits /api/healthz, 30 s start period, 10 s interval
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://localhost:${PORT}/api/healthz || exit 1

CMD ["node", "--enable-source-maps", "./dist/index.mjs"]
