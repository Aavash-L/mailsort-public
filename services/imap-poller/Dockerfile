# syntax=docker/dockerfile:1
#
# Built from the repository root, because the poller shares the provider
# interface, presets and signing code with the Worker (src/lib):
#
#   fly deploy --config services/imap-poller/fly.toml \
#              --dockerfile services/imap-poller/Dockerfile .
#
# The result is Node plus one bundled file. No node_modules, no Next app.

FROM node:22-slim AS build
ENV CI=true
RUN corepack enable && corepack prepare pnpm@11.0.9 --activate
WORKDIR /repo

# The root package.json is swapped for a stub so the install fetches only
# the poller's dependencies, not the whole Next app. The poller's own entry
# in the lockfile is untouched, so its versions stay exactly as pinned.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN echo '{"name":"mailsort","private":true}' > package.json
COPY services/imap-poller/package.json services/imap-poller/
RUN pnpm install --filter imap-poller --no-frozen-lockfile

COPY services/imap-poller/ services/imap-poller/
COPY src/lib/imap/ src/lib/imap/
COPY src/lib/internal/ src/lib/internal/
COPY src/lib/providers/types.ts src/lib/providers/errors.ts src/lib/providers/path.ts src/lib/providers/
COPY src/lib/db/types.ts src/lib/db/
RUN pnpm --filter imap-poller build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/imap-poller/dist/index.mjs ./index.mjs
# Not root: nothing here needs it, and this process handles mailbox passwords.
USER node
EXPOSE 8080
CMD ["node", "index.mjs"]
