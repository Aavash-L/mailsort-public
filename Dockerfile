# syntax=docker/dockerfile:1
#
# The Next app. `docker compose up` builds it along with everything it needs to
# run locally; services/imap-poller has its own image.

FROM node:24-slim AS build
ENV CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.0.9 --activate
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY services/imap-poller/package.json services/imap-poller/
RUN pnpm install --frozen-lockfile --filter mailsort

COPY . .

# Compiled into the browser bundle, so they are fixed at build time. All of
# them are public; secrets are only ever passed when the container starts.
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=""
# Next inlines blank values without complaint and every database page then
# 500s, so stop here instead.
RUN : "${NEXT_PUBLIC_APP_URL:?build arg is required}" \
      "${NEXT_PUBLIC_SUPABASE_URL:?build arg is required}" \
      "${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?build arg is required}"
RUN NEXT_OUTPUT=standalone pnpm build

FROM node:24-slim
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
# The server also reads these at runtime (src/lib/env.ts).
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
WORKDIR /app
COPY --from=build --chown=node:node /repo/.next/standalone ./
COPY --from=build --chown=node:node /repo/.next/static ./.next/static
COPY --chown=node:node docker/start.mjs ./
# Not root: nothing here needs it, and this process handles mailbox tokens.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/robots.txt', { headers: { 'x-forwarded-proto': 'https' } }).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "start.mjs"]
