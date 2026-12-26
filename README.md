# Mailsort

An AI email organizer. It sorts incoming mail — and the last 14 days of
existing mail — into folders you approve, using rules you can edit in plain
English. It does not compose, reply, or delete. It is not an inbox client.

## Stack

Next.js (App Router) · Supabase (Postgres, Auth, RLS, Vault) · Inngest ·
Anthropic (`claude-haiku-4-5` for classification, `claude-sonnet-5` for
onboarding chat and rule parsing) · Stripe · Tailwind + shadcn/ui · Vercel

## Status

All ten build phases are complete. 397 unit tests, 17 live tests against a real
mailbox and a real model, 67 checks against the live database.

| | |
|---|---|
| Auth + OAuth | Google and Microsoft, tokens in Supabase Vault |
| Providers | Gmail and Outlook behind one adapter interface |
| Classification | rules, sender cache, `claude-haiku-4-5`, confidence gate |
| Onboarding | 14-day metadata scan, `claude-sonnet-5` chat, plan preview |
| Live sorting | webhooks, Inngest queue, renewal crons, delta sweep |
| Backfill | 14 days, newest first, resumable, with progress |
| Trust | activity feed, undo at three granularities, learning loop |
| Teams | roles, invitations, shared mailboxes |
| Billing | Stripe, four plans, quota enforced before any spend |

## Running locally

1. Run `docker compose up --build`, then open http://localhost:3000. Postgres, sign-in and background jobs are included; no accounts or keys needed.
2. Emails are printed instead of sent: get your sign-up code with `docker compose logs supabase`.
3. To connect real mail and use the AI, copy `.env.example` to `.env.local`, add your Google or Microsoft and Anthropic keys, and run it again.

## Getting set up

### Applying migrations

Either link the project once and push:

```bash
pnpm exec supabase login
pnpm exec supabase link --project-ref <your-ref>
pnpm db:push
```

…or set `SUPABASE_DB_URL` in `.env.local` and skip the login entirely:

```bash
pnpm db:push
```

Use the **session-mode pooler** URI from Dashboard → Connect, not the direct
one. `db.<ref>.supabase.co` is IPv6-only on current projects, so it is
unreachable from most home and office networks:

```
postgresql://postgres.<ref>:PASSWORD@aws-0-<region>.pooler.supabase.com:5432/postgres
```

URL-encode any punctuation in the password (`*` becomes `%2A`).

### Verifying a deployment

```bash
pnpm verify:remote "$SUPABASE_DB_URL"
```

Asserts what unit tests cannot: RLS is genuinely enabled on all fourteen
tables, `oauth_tokens` has no policies and no grants, the publishable key is
blind to tenant data and to the Vault RPCs, the signup trigger provisions an
org/membership/billing row, and a secret round-trips through Vault. It creates
a throwaway user and purges it, along with its org, at the end.

`pnpm check` runs typecheck, lint and tests together.

### Supabase

Create a project, then enable the Vault extension (Database → Extensions →
`supabase_vault`). Migration `0001` enables it too, so this is belt and
braces. Take the project URL and both API keys from Project Settings → API
Keys. `sb_publishable_…` is safe in the browser; `sb_secret_…` bypasses RLS
and belongs only in server env.

Auth providers do **not** need to be configured in the Supabase dashboard.
Mailsort runs its own OAuth flow (see below) and mints Supabase sessions
server-side, so Google and Microsoft credentials live only in this app's env.

### Google (Gmail)

1. Google Cloud Console → new project → enable the **Gmail API**.
2. OAuth consent screen: External, add the `gmail.modify` scope. This is a
   restricted scope, so production use needs Google verification (a CASA
   security assessment). Test users work until then.
3. Credentials → OAuth client ID → Web application.
   - Authorized redirect URI: `{NEXT_PUBLIC_APP_URL}/api/auth/google/callback`

### Microsoft (Outlook)

1. Entra ID → App registrations → New registration.
   - Supported account types: **multi-tenant + personal Microsoft accounts**.
   - Redirect URI (Web): `{NEXT_PUBLIC_APP_URL}/api/auth/microsoft/callback`
2. API permissions (delegated): `Mail.ReadWrite`, `offline_access`, `openid`,
   `email`, `profile`. Add `Mail.ReadWrite.Shared` if you want shared
   mailboxes on the Team plan.
3. Certificates & secrets → new client secret.

## Architecture notes

### Why we run our own OAuth flow

Supabase Auth can sign users in with Google and Microsoft, but it does not
persist the provider's refresh token, and a second sign-in is an awkward way
to attach a second mailbox. So `/api/auth/[provider]/start` and `/callback`
implement the authorization-code flow with PKCE directly. The callback:

1. exchanges the code and verifies the `id_token` against the provider's JWKS
   (audience, issuer, nonce, and — for Google — `email_verified`),
2. mints a Supabase session for the verified address using a single-use link
   redeemed server-side, and
3. stores the refresh token in Supabase Vault, keyed to a new mailbox row.

`intent=connect` skips step 2, which is how a user adds a second, third or
shared mailbox without disturbing their session.

### Token storage

No OAuth token ever sits in a normal column. `public.oauth_tokens` holds Vault
secret ids only, and the Vault RPCs are granted to `service_role` alone — a
leaked anon key reads nothing. `purge_mailbox_secrets()` deletes the Vault
rows before the mailbox, so disconnecting really does destroy the grant.

### Provider adapters

`src/lib/providers` is the only code that knows Gmail from Outlook. Everything
above it takes a `MailAdapter` and speaks in folder *paths*, which is what will
let an IMAP adapter drop in without touching the classifier.

The two mailbox models differ more than they look:

| | Gmail | Outlook |
|---|---|---|
| Filing | add a label, drop `INBOX` | a real move between folders |
| Message id | stable across filing | **changes on every move** |
| Metadata | `format=metadata`, batched 50 at a time | free with `$select` while listing |
| Change feed | one `historyId` for the mailbox | a delta link per folder |
| Push lifetime | 7 days | just under 3 days |

`MoveResult.newMessageId` exists because of row two: a Graph move recreates the
message, and losing the new id would make the next delta pass treat the same
mail as unseen.

Every call goes through `providerFetch`, which retries 429s and 5xx with
exponential backoff plus full jitter, honours `Retry-After`, and caps
concurrency per mailbox — providers throttle per user, so the mailbox is the
unit that matters. `ProviderError` gives the pipeline a provider-agnostic
vocabulary: `isRetryable` and `needsReauth` are what the queue actually
branches on. A Google 403 for `rateLimitExceeded` is mapped to `rate_limited`
rather than `forbidden`, because those two want opposite responses.

### Classification pipeline

`src/lib/classification` runs four stages per message, in this order:

1. **Rules** — deterministic matching on sender, domain, subject, recipient,
   list header, attachments. Rules always win; a rule match never reaches the
   model, and never reaches the cache either.
2. **Sender cache** — a sender already understood at high confidence is filed
   the same way again, with no model call. Most mailboxes are dominated by a
   few dozen repeat senders, so this is where the cost savings live.
3. **The model** — `claude-haiku-4-5`, given sender, subject, the provider's
   own preview string, and the folder list. Classification is high-volume and
   low-judgement, which is why it is not on a larger model.
4. **The confidence gate** — at or above the mailbox threshold (0.85 by
   default) the message moves. Below it, the message goes to Review with the
   suggested destination attached, so the user sees what we *would* have done.

`classifyMessage` is a pure function with its stages injected, so every branch
above is unit-tested without a database or an API key.

**Folder creation has three guards**, in order: an existing near-match always
wins (`Acme` files into `Clients/Acme Corp` rather than making a second
folder), a new folder must sit under a top-level folder the user approved, and
a sender must have been seen at least twice. Fail any of them and the message
goes to Review with the suggestion intact rather than being filed somewhere
plausible-looking.

**Idempotency** is the unique index on `(mailbox_id, provider_message_id)`. If
a webhook and the backfill reach the same message together, the second one
finds the row and stops.

### Onboarding

`src/lib/onboarding` runs scan -> draft -> edit -> confirm.

The **scan** reads the last 14 days, capped at 500 messages, metadata only, and
clusters by sender domain. Clustering is what makes the plan feel personal: the
model is handed "47 messages from linkedin.com, mailing list" rather than 500
unrelated rows, and the long tail is collapsed to a count so one-off domains do
not eat the context window.

The **chat** runs on `claude-sonnet-5` — one conversation per mailbox where the
reasoning is the whole point, unlike classification. Each turn returns both a
reply and the complete plan, so the plan is the state and the transcript is
just history. Only the last few turns are replayed.

The **Organization Plan** is validated structurally before it can be confirmed,
because a model cannot be trusted to get this right every time: no duplicate
folders (case-insensitively), every nested folder's parent present, every rule
pointing at a folder the plan actually creates. Errors block confirmation;
warnings are shown and do not.

**Confirm** creates folders shallowest-first so a parent always exists before
its child, marks the review folder, saves the rules, turns sorting on, and
queues the backfill. Every step is idempotent, so a retry after a partial
failure resumes rather than making a second set of folders.

### Live sorting

Webhooks do two things and nothing else: prove the call is genuine, and
publish an Inngest event. They never classify inline — Pub/Sub redelivers
anything it does not get a prompt 2xx for, and Graph drops a subscription
after enough slow responses, so one slow model call inline becomes a retry
storm. A test asserts the Gmail handler makes no outbound request of its own.

Authentication differs by provider. Pub/Sub signs push requests with an OIDC
token, verified against Google's JWKS with the audience pinned to our own
endpoint; a shared secret is the fallback for local tunnels, whose URL matches
no audience. Graph has no signature — the `clientState` we set when creating
the subscription is the only proof a notification came from ours.

Four jobs, all funnelling into one place:

| Job | Trigger | Concurrency |
|---|---|---|
| `sync-mailbox` | webhook or sweep | 1 per mailbox |
| `sort-batch` | fan-out from sync | 3 per mailbox |
| `subscribe-mailbox` | confirm, or renewal cron | 1 per mailbox |
| `renew-subscriptions` | every 6 hours | — |
| `sweep-mailboxes` | every 15 minutes | — |

`sync-mailbox` is limited to one run per mailbox because two delta passes
racing would advance the stored cursor concurrently and lose changes between
them. When a provider refuses the cursor — Gmail history ids age out in about
a week — it re-lists a bounded window rather than concluding nothing happened.

The sweep is the safety net. Push notifications get dropped: a subscription
lapses, a deploy misses a delivery, Pub/Sub gives up. Every active mailbox is
swept regardless, which is cheap because already-decided messages are filtered
out before any provider call or model call.

Renewal runs every six hours against lifetimes of seven days (Gmail) and just
under three (Graph), so a single failed run is never why a mailbox goes quiet.

### The body preview

The spec calls for the first 500 characters of the body. Rather than download
bodies, both adapters use the preview string the provider already returns —
Gmail's `snippet`, Graph's `bodyPreview` — so there is no extra request and no
full body anywhere in the process. It is **opt-in** (`includeBodyPreview`), the
key is absent from metadata otherwise, and it is never written to the database:
it exists only in the request to the model. Tests assert all three.

### Tenancy

Every tenant table carries `org_id` with RLS on. Personal users are an org of
one, created by the signup trigger. Membership lookups go through
`SECURITY DEFINER` helpers so policies do not recurse. `oauth_tokens` and
`provider_subscriptions` have RLS on and no policies at all: service role only.

### Deleting everything

Order matters, so it is asserted by a test: cancel the provider's watch first,
then destroy the Vault secrets, then the rows. Reversed, you leave a live
subscription pointed at a mailbox you can no longer identify and an OAuth grant
nobody can revoke.

Cancelling a subscription is best effort — a provider refusing must never be
the reason someone cannot delete their data; those expire on their own within
days. A team that still has other members is left alone and the leaver is
simply removed, because deleting a shared workspace would destroy other
people's data. Confirmation is typing the address, not ticking a box.

The claims on the landing page are tested against the code: the adapters have
no path that trashes or sends, the requested scopes cannot send, and the schema
has nowhere to put a message body.

### What we never store

Message bodies, snippets, and attachments. `email_decisions` keeps sender,
subject, timestamps, folder paths and a reason — the minimum needed for the
activity feed and undo. `tests/schema.test.ts` fails the build if a column
that could hold a body is ever added.
