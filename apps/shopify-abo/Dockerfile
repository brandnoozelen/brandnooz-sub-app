# syntax=docker/dockerfile:1
# Quelle: wawisys apps/admin/Dockerfile (Stand 03.12.2026).
# Build-Kontext: Repo-Root (docker build -f apps/shopify-abo/Dockerfile .)
# Ein Image für app und worker (docs/ENTSCHEIDUNGEN.md Punkt 4).
FROM node:24-alpine AS base
RUN npm install -g pnpm@10.33.2 turbo@2.11.13
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS pruner
WORKDIR /repo
COPY . .
RUN turbo prune @bnz-abo/shopify-abo --docker

FROM base AS builder
WORKDIR /repo
COPY --from=pruner /repo/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ .
# turbo prune übernimmt keine Root-Konfiguration außerhalb der Pakete
COPY tsconfig.base.json ./
RUN turbo run build --filter=@bnz-abo/shopify-abo
# Migrationsprogramm mit eigenen Produktionsabhängigkeiten (drizzle-orm, postgres)
RUN pnpm --filter @bnz-abo/db deploy --prod --legacy /migrate

FROM node:24-alpine AS runner
WORKDIR /app
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=builder --chown=node:node /repo/apps/shopify-abo/.next/standalone ./
COPY --from=builder --chown=node:node /repo/apps/shopify-abo/.next/static ./apps/shopify-abo/.next/static
COPY --from=builder --chown=node:node /migrate /migrate
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
# app: erst offene Migrationen (als Besitzer-Rolle), dann der Server.
# worker: gleiches Image mit RUN_WORKER=1 und Befehl „node apps/shopify-abo/server.js“ (compose.yml).
CMD ["sh", "-c", "node /migrate/dist/migrate.js && exec node apps/shopify-abo/server.js"]
