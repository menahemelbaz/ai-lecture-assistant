# AI Lecture Assistant — Server

Backend for the extension. It receives transcription, chat, summary and quiz
requests from the extension, calls OpenAI with the server's own key, and returns
the results. Prompts and model choice live here, so the extension can only ask
for a feature, never send its own prompt or pick a model.

**Status:** step 3 of the migration (Google sign-in and sessions on top of
step 2's Postgres, daily quotas and free-tier ceiling). Deployed on Render at
`https://lecture-assistant-server.onrender.com`. The extension signs in from
its options page; its AI features switch to the server in step 4. Payments
come later.

## What the server stores

In Postgres: users (id, Google subject, email, plan), sign-in sessions (only
a SHA-256 of each session token, never the token), per-user daily
usage counters (audio seconds, AI actions, estimated cost), the month's total
estimated free-tier cost, and quiz sets (id, owner, creation time, questions
used). Audio and transcripts are processed per request and never written to
the database, disk or logs. Logs contain the request method, URL, status, the
internal user id and per-call usage numbers (audio seconds, token counts,
estimated cost), never request bodies, emails or headers.

## Run locally

Requires Node.js 22+ and PostgreSQL (17 on Render).

```bash
cd server
npm install
createdb lecture_assistant_dev                        # local Postgres
createdb lecture_assistant_test                       # only for integration tests
cp .env.example .env       # then fill in OPENAI_API_KEY, DATABASE_URL (GOOGLE_CLIENT_ID is prefilled; DEV_AUTH_TOKEN optional)
npm run dev                # builds, applies migrations, starts on http://localhost:3000
npm test                   # unit + route tests (no OpenAI calls, no database)

# Postgres integration tests (the test database is wiped first):
TEST_DATABASE_URL=postgres://localhost/lecture_assistant_test npm test
```

### Database

- Plain SQL migrations in `migrations/NNN_name.sql`, applied in order at
  startup (`src/db/migrate.ts`). Each runs once, in a transaction, recorded in
  `schema_migrations`; a Postgres advisory lock stops two instances from
  migrating at the same time. Never edit an applied migration: add a new file.
- Data access goes through the `UsageStore` interface (`src/db/store.ts`):
  `PgUsageStore` in production, `MemoryUsageStore` in route tests.

| Table | Columns |
|---|---|
| `users` | `id` uuid PK, `google_sub` text unique (Google `sub`; `'dev'` for the dev token), `email` text null (updated at each sign-in), `plan` text default `'free'`, `created_at` |
| `sessions` | `id` uuid PK, `user_id` (cascade delete), `token_hash` bytea unique (SHA-256, 32 bytes), `created_at`, `expires_at` |
| `daily_usage` | PK (`user_id`, `day`), `day` = Israel calendar date, `audio_seconds` numeric(12,3), `ai_actions` int, `est_cost_usd` numeric(14,8) |
| `monthly_spend` | `month` date PK (1st of the Israel month), `free_tier_cost_usd` numeric(14,8) |
| `quiz_sets` | `id` uuid PK, `user_id`, `created_at`, `questions_used` int |

### Quotas and the free-tier ceiling

- Free plan, per user per Israel calendar day: `FREE_DAILY_AUDIO_MINUTES`
  (60) of transcription and `FREE_DAILY_AI_ACTIONS` (15) AI actions. Both reset
  at midnight `Asia/Jerusalem`.
- One AI action = one `/v1/ask`, one `/v1/summary`, or one quiz set
  (`/v1/quiz/topics` + up to 5 `/v1/quiz/question` within 2 hours).
- Before each OpenAI call the server reserves the amount (audio seconds
  measured from the WAV header, or 1 action) with one atomic SQL statement
  that only succeeds if the result stays within the limit, so parallel
  requests can't overshoot. A failed call (or unusable model output, or
  "not enough content" for quiz topics) is refunded.
- After each successful call the estimated OpenAI cost (prices in
  `src/config.ts`) is added to the user's day and to the month's free-tier
  total. When that total reaches `FREE_TIER_MONTHLY_BUDGET_USD`, free users get
  `free_tier_paused` until the 1st of next month (Israel time). Requests
  already in flight can overshoot by their own cost.

### Smoke test against OpenAI

With the server running in one terminal:

```bash
# A 5-second test chunk from any recording:
ffmpeg -i lecture.mp3 -ss 60 -t 5 -ac 1 -ar 16000 -c:a pcm_s16le chunk.wav

node --env-file=.env scripts/smoke.mjs chunk.wav            # transcript = the chunk's text
node --env-file=.env scripts/smoke.mjs chunk.wav lecture.txt # with a longer transcript
```

Each run uses 3 AI actions plus the chunk's audio seconds from the dev user's
daily quota, and prints `/v1/usage` at the end. It asks two quiz questions on
different topics of one set: with `prompt_cache_key`, the second should show
`cachedPromptTokens` > 0 in the `ai_usage` log line. Step 1b results are in
`docs/server-plan.md`.

## Authentication

Sign-in is Google only. The extension uses `chrome.identity.launchWebAuthFlow`
with a Google OAuth client of type **Web application** (not
`chrome.identity.getAuthToken`, which needs the user signed in to the Chrome
profile and works only in Chrome).

1. The extension picks a random nonce and opens
   `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`,
   `response_type=id_token`, `redirect_uri` =
   `chrome.identity.getRedirectURL()`, `scope=openid email profile`, the nonce
   and `prompt=select_account`.
2. It takes `id_token` from the redirect URL's fragment and sends
   `POST /v1/auth/google { idToken, nonce }`.
3. The server verifies the token locally (`src/google.ts`, `jose`): RS256
   signature against Google's JWKS (fetched from
   `https://www.googleapis.com/oauth2/v3/certs` and cached), `iss`
   (`accounts.google.com` or `https://accounts.google.com`), `aud` =
   `GOOGLE_CLIENT_ID`, `exp` (30 s clock leeway), `email_verified === true`,
   and `nonce` equal to the one sent. Only the rejection reason is logged.
4. It creates the user by `google_sub` (or updates its email), deletes that
   user's expired sessions, creates a session and returns
   `{ ok, sessionToken, expiresAt, email }`.
5. Every other `/v1/*` request sends `Authorization: Bearer <sessionToken>`.
   `src/auth.ts` (the only place that resolves the user) looks the session up
   by the token's SHA-256 with `expires_at > now`, joined with its user, in
   one SELECT; no write per request.

**Sessions:** the token is 32 random bytes (base64url, 43 chars); only its
SHA-256 is stored. Lifetime `SESSION_TTL_DAYS` (30). One user may have several
sessions (several browsers). `POST /v1/auth/logout` deletes the current one.
Expired sessions are deleted when that user signs in again.

**Dev token (optional):** if `DEV_AUTH_TOKEN` is set (≥ 32 chars) and the
bearer token is not a valid session, a timing-safe match maps the request to
the `'dev'` user (used by `scripts/smoke.mjs`). Unset = disabled. It will be
removed from Render after step 4. Generate one with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OPENAI_API_KEY` | — (required) | Server's OpenAI key. Use a dedicated project with a monthly spend limit. |
| `GOOGLE_CLIENT_ID` | — (required) | Google OAuth client ID ("Web application"); the `aud` every ID token must carry. Public; set in `render.yaml`. |
| `SESSION_TTL_DAYS` | `30` | Session lifetime. |
| `DEV_AUTH_TOKEN` | — (optional, ≥ 32 chars when set) | Shared test token mapped to the `'dev'` user. Unset = disabled. |
| `DATABASE_URL` | — (required) | Postgres connection string. On Render it comes from the database. |
| `DATABASE_SSL` | `false` | `true`: TLS with certificate check; `no-verify`: TLS without it. Render's internal URL needs none. |
| `DATABASE_POOL_MAX` | `10` | Max Postgres connections per instance. |
| `FREE_DAILY_AUDIO_MINUTES` | `60` | Free plan: transcription minutes per Israel day. |
| `FREE_DAILY_AI_ACTIONS` | `15` | Free plan: AI actions per Israel day. |
| `FREE_TIER_MONTHLY_BUDGET_USD` | `50` | Estimated OpenAI cost of all free users per month before the free tier pauses. |
| `PROMPT_CACHE_KEY_ENABLED` | `true` | Send OpenAI a hashed per-user, per-feature `prompt_cache_key`. Set `false` if the model rejects it. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address (Render sets `PORT`). |
| `CHAT_MODEL` | `gpt-6-luna` | Model for ask, summary and quiz. |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | Speech-to-text model. |
| `MAX_TRANSCRIPT_CHARS` | `200000` | Transcript limit (~6 hours of Hebrew at a slow pace; less for fast speakers). |
| `MAX_AUDIO_SECONDS` | `30` | Longest accepted audio chunk. |
| `OPENAI_TIMEOUT_MS` | `60000` | Timeout per OpenAI call. |

Reasoning effort, output-token limits, OpenAI prices and quiz-set rules are in
`src/config.ts`.

## API

All `/v1/*` endpoints except `/v1/config` and `/v1/auth/google` need
`Authorization: Bearer <sessionToken>` (or the dev token, when enabled).
Errors always look like `{ "ok": false, "errorKind": "...", "error": "..." }`.

| Endpoint | Body | Success response |
|---|---|---|
| `GET /health` | — | `{ ok }` |
| `GET /v1/config` | — | `{ ok, limits: { maxTranscriptChars, maxQuestionChars, maxAudioSeconds } }` |
| `POST /v1/auth/google` (public) | `{ idToken, nonce }` (token ≤ 4096 chars, JWT shape; nonce 16–128 base64url chars; body ≤ 8 KB) | `{ ok, sessionToken, expiresAt, email }` |
| `POST /v1/auth/logout` | — | `{ ok }` (deletes the current session; dev token: just `ok`) |
| `POST /v1/transcribe` | raw WAV, `Content-Type: audio/wav` (mono, 16-bit PCM) | `{ ok, text, seconds }` |
| `POST /v1/ask` | `{ question, transcript }` | `{ ok, answer }` |
| `POST /v1/summary` | `{ transcript }` | `{ ok, summary }` (Markdown + LaTeX) |
| `POST /v1/quiz/topics` | `{ transcript }` | `{ ok, enoughContent, topics?, quizSetId? }` (1 action; refunded when there are no topics) |
| `POST /v1/quiz/question` | `{ quizSetId, transcript, topic, previousQuestions? }` | `{ ok, enoughContent, question?, options? }` (not an action; max 5 per set, set valid 2 h) |
| `GET /v1/usage` | — | `{ ok, plan, day, resetsAt, audio: { usedSeconds, limitSeconds }, aiActions: { used, limit }, freeTierPaused, freeTierResetsAt? }` |

| `errorKind` | HTTP | When |
|---|---|---|
| `unauthorized` | 401 | Missing, unknown or expired session token (and not the dev token) |
| `invalid_google_token` | 401 | `/v1/auth/google`: the ID token failed verification (signature, issuer, audience, expiry, unverified email, nonce) |
| `invalid_request` | 400 | Malformed body, missing or unknown fields |
| `too_large` | 413 | Body over 1 MB, a field over its limit, audio chunk too long |
| `unsupported_audio` | 400 | Not mono 16-bit PCM WAV |
| `quota_exceeded` | 429 | Daily quota used up. Adds `quota: "audio" \| "ai_actions"` and `resetsAt` (next midnight, Israel time, ISO). |
| `free_tier_paused` | 429 | Monthly free-tier budget spent. Adds `resetsAt` (1st of next month, Israel time). |
| `quiz_set_invalid` | 409 | `quizSetId` unknown / another user's, expired, or all 5 questions used. Adds `reason: "not_found" \| "expired" \| "exhausted"`. |
| `service_busy` | 503 | OpenAI rate-limited the server's account; or, on `/v1/auth/google`, Google's keys could not be fetched |
| `timeout` | 504 | OpenAI did not answer in time |
| `upstream_failed` | 502 | Any other OpenAI failure, or malformed model output |

## Abuse protection (cost control)

1. JSON bodies over 1 MB and audio bodies over 1 MB are rejected before parsing.
2. The transcript is capped at `MAX_TRANSCRIPT_CHARS`; the request is rejected
   before any OpenAI call.
3. Every other field has its own limit; unknown fields are rejected.
4. Model, prompt, reasoning effort and output-token limit are fixed per
   endpoint on the server.
5. Audio duration is measured by the server from the WAV header, never taken
   from the client.
6. Per-user daily quotas and the monthly free-tier ceiling (see "Quotas").
   Per-user / per-IP request rate limiting comes in step 5.

## Deploy to Render

1. Render dashboard → **New → Blueprint** → pick this repository. Render reads
   `render.yaml` (repo root): a web service (Frankfurt, `0.5c-512mb` =
   Starter) built from `server/`, and a Postgres 17 database (`0.1c-256mb` =
   Basic-256mb) reachable only from the service.
2. Fill in the prompted variables: `OPENAI_API_KEY` (the server's own
   OpenAI project) and, optionally, `DEV_AUTH_TOKEN` (a fresh random token,
   not the local one; leave it out to disable dev auth). `DATABASE_URL` comes
   from the database and `GOOGLE_CLIENT_ID` from `render.yaml`
   automatically.
3. Optional: to change the free-tier ceiling or the daily limits, add
   `FREE_TIER_MONTHLY_BUDGET_USD` (default 50), `FREE_DAILY_AUDIO_MINUTES` or
   `FREE_DAILY_AI_ACTIONS` in the service's Environment settings (they are not
   in `render.yaml`, so a Blueprint sync won't reset them).
4. After the deploy, the log shows `migrations_done`, and
   `curl https://<service>.onrender.com/health` returns `{"ok":true}`.
5. Smoke test against it: `SMOKE_URL=https://<service>.onrender.com` plus
   `DEV_AUTH_TOKEN` set to the Render token (or `SMOKE_TOKEN` set to a session
   token from a real sign-in; variables already in the environment take
   precedence over `--env-file`), then
   `node --env-file=.env scripts/smoke.mjs chunk.wav`.

## Layout

```
src/
  index.ts        entry point (config + database + migrations + OpenAI providers + listen)
  app.ts          Fastify app, error handling, route registration
  config.ts       environment variables and all limits
  auth.ts         resolves the user (session token → user; optional dev token → 'dev' user)
  google.ts       Google ID-token verification (jose, cached JWKS; injectable for tests)
  quota.ts        daily quotas, free-tier ceiling, cost estimates
  time.ts         Israel-time day / month boundaries (DST-safe)
  db/             UsageStore interface, Postgres + in-memory stores, pool, migration runner
  ai.ts           provider interfaces (chat, transcription)
  openai.ts       OpenAI implementation of the providers
  prompts.ts      prompts for every feature (moved from the extension)
  wav.ts          WAV header parsing / duration
  errors.ts       error response helpers
  routes/         auth (Google sign-in, logout), transcribe, chat features (ask, summary, quiz), usage
migrations/       plain SQL migrations, applied at startup
test/             unit + route tests with fake providers, the in-memory store and a
                  locally generated "Google" key pair (no calls to Google);
                  db.integration.test.ts runs only with TEST_DATABASE_URL
scripts/smoke.mjs manual end-to-end check with a real key
```
