# syntax=docker/dockerfile:1.7
# Book&Go — Multi-stage production Dockerfile for Google Cloud Run (Node.js 22)
# Build frontend (Vite) + compile Express server (esbuild -> dist-server/server.mjs)

FROM node:22-slim AS builder

WORKDIR /app

# Install dependencies (devDependencies needed for Vite & esbuild compilation)
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy application source (respecting .dockerignore; NEVER copies .env files, local data, or AI Studio sandbox firebase-applet-config.json)
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server
COPY server.ts ./

# Target deployment environment for strict fail-fast frontend Firebase validation ("staging" | "production")
ARG APP_ENV="production"

# PUBLIC browser-only build args (embedded in client JS bundle; NEVER pass server secrets here)
ARG VITE_GOOGLE_MAPS_API_KEY=""
ARG VITE_TURNSTILE_SITE_KEY=""
ARG VITE_FIREBASE_APP_CHECK_SITE_KEY=""
ARG VITE_FIREBASE_PROJECT_ID=""
ARG VITE_FIREBASE_API_KEY=""
ARG VITE_FIREBASE_AUTH_DOMAIN=""
ARG VITE_FIREBASE_APP_ID=""
ARG VITE_FIREBASE_DATABASE_ID=""
ARG VITE_FIREBASE_STORAGE_BUCKET=""
ARG VITE_FIREBASE_MESSAGING_SENDER_ID=""

ENV APP_ENV=${APP_ENV} \
    VITE_GOOGLE_MAPS_API_KEY=${VITE_GOOGLE_MAPS_API_KEY} \
    VITE_TURNSTILE_SITE_KEY=${VITE_TURNSTILE_SITE_KEY} \
    VITE_FIREBASE_APP_CHECK_SITE_KEY=${VITE_FIREBASE_APP_CHECK_SITE_KEY} \
    VITE_FIREBASE_PROJECT_ID=${VITE_FIREBASE_PROJECT_ID} \
    VITE_FIREBASE_API_KEY=${VITE_FIREBASE_API_KEY} \
    VITE_FIREBASE_AUTH_DOMAIN=${VITE_FIREBASE_AUTH_DOMAIN} \
    VITE_FIREBASE_APP_ID=${VITE_FIREBASE_APP_ID} \
    VITE_FIREBASE_DATABASE_ID=${VITE_FIREBASE_DATABASE_ID} \
    VITE_FIREBASE_STORAGE_BUCKET=${VITE_FIREBASE_STORAGE_BUCKET} \
    VITE_FIREBASE_MESSAGING_SENDER_ID=${VITE_FIREBASE_MESSAGING_SENDER_ID}

# Enforce staging/production build mode (blocks accidental AI Studio sandbox fallback) and compile frontend + server
RUN [ "$APP_ENV" = "staging" ] || [ "$APP_ENV" = "production" ] || (echo "ERROR: Docker build requires APP_ENV=staging or APP_ENV=production" >&2 && exit 1) \
    && npm run build && npm run build:server

# Strip devDependencies before copying node_modules to minimal runtime stage
RUN npm prune --omit=dev

# ---------------------------------------------------------------------------
# Runtime Stage — Minimal Node.js 22 non-root container for Google Cloud Run
# ---------------------------------------------------------------------------
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

# Copy only runtime artifacts
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/dist-server ./dist-server

# Writable fallback directory for non-root user (Firestore IAM is primary in Cloud Run)
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-server/server.mjs"]
