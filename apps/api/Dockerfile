ARG NODE_IMAGE=node:22.22.0-bookworm-slim

FROM ${NODE_IMAGE} AS base
WORKDIR /workspace
ENV COREPACK_HOME=/tmp/corepack
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@11.5.3 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.tests.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/formula-engine/package.json packages/formula-engine/package.json
COPY business-configs/customer-contract-standard/package.json business-configs/customer-contract-standard/package.json

FROM base AS dependencies
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
  pnpm config set store-dir /pnpm/store \
  && pnpm install --frozen-lockfile

FROM dependencies AS builder
COPY . .
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build?schema=public
RUN pnpm --filter @internal-multitable/shared build \
  && pnpm --filter @internal-multitable/formula-engine build \
  && pnpm --filter @internal-multitable/business-configs-customer-contract-standard build \
  && pnpm --filter @internal-multitable/api db:generate \
  && pnpm --filter @internal-multitable/api build

FROM builder AS production-dependencies
RUN pnpm --config.inject-workspace-packages=true --filter @internal-multitable/api deploy --prod /production/api

FROM builder AS migration
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@internal-multitable/api", "db:deploy"]

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production API_PORT=3001
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 app \
  && useradd --system --uid 1001 --gid app app
COPY --from=production-dependencies --chown=app:app /production/api/node_modules ./node_modules
COPY --from=builder --chown=app:app /workspace/apps/api/dist ./dist
COPY --from=builder --chown=app:app /workspace/apps/api/prisma ./prisma
COPY --from=builder --chown=app:app /workspace/apps/api/package.json ./package.json
RUN mkdir -p /data/attachments /tmp/imports /tmp/exports \
  && chown -R app:app /data /tmp/imports /tmp/exports \
  && chmod 700 /data/attachments /tmp/imports /tmp/exports
USER app
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
