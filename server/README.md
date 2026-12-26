# AI Lecture Assistant — Server

Backend for the extension. It receives transcription, chat, summary and quiz
requests from the extension, calls OpenAI with the server's own key, and returns
the results. Prompts and model choice live here, so the extension can only ask
for a feature, never send its own prompt or pick a model.

**Status:** step 5 of the migration (account deletion and rate limiting on
top of Google sign-in, Postgres, daily quotas and the free-tier ceiling).
Deployed on Render at `https://lecture-assistant-server.onrender.com`; the
extension uses it for every AI feature since step 4. Payments come later.

## What the server stores

In Postgres: users (id, Google subject, email, plan), sign-in sessions (only
a SHA-256 of each session token, never the token), per-user daily
usage counters (audio seconds, AI actions, board frames, estimated cost), the month's total
estimated free-tier cost, and quiz sets (id, owner, creation time, questions
used), and, after an account is deleted, that day's audio seconds, AI
actions and board frames under a SHA-256 of the Google subject until the Israel day ends (see
`DELETE /v1/account`). Audio, transcripts, board images and the text read
from them are processed per request and never written to the database, disk
or logs. Logs contain the request method,
URL, status, response time, the client IP address (Fastify's default request
log), the internal user id and per-call usage numbers (audio seconds, token
counts, estimated cost), never request bodies, emails or headers.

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
| `daily_usage` | PK (`user_id`, `day`), `day` = Israel calendar date, `audio_seconds` numeric(12,3), `ai_actions` int, `board_frames` int (migration 004), `est_cost_usd` numeric(14,8) |
| `monthly_spend` | `month` date PK (1st of the Israel month), `free_tier_cost_usd` numeric(14,8) |
| `quiz_sets` | `id` uuid PK, `user_id`, `created_at`, `questions_used` int |
| `deleted_account_usage` | PK (`google_sub_hash`, `day`), `audio_seconds`, `ai_actions`, `board_frames` (migration 004) |

### Quotas and the free-tier ceiling

- Free plan, per user per Israel calendar day: `FREE_DAILY_AUDIO_MINUTES`
  (60) of transcription, `FREE_DAILY_AI_ACTIONS` (15) AI actions and
  `FREE_DAILY_BOARD_FRAMES` (300) board frames (`/v1/board`; a separate
  counter, not an AI action). All reset at midnight `Asia/Jerusalem`.
- One AI action = one `/v1/ask`, one `/v1/summary`, or one quiz set
  (`/v1/quiz/topics` + up to 5 `/v1/quiz/question` within 2 hours).
- Before each OpenAI call the server reserves the amount (audio seconds
  measured from the WAV header, or 1 action) with one atomic SQL statement
  that only succeeds if the result stays within the limit, so parallel
  requests can't overshoot. A failed call (or unusable model output, or
  "not enough content" for quiz topics) is refunded.
- Every quiz question is checked by a second model call before it is returned
  (see "Quiz question check"). One request uses one of the set's 5 questions
  however many model calls it makes, and gives it back if it returns none.
- Every summary is checked by a second model call (see "Summary check"). Both
  calls are one AI action.
- After each successful call the estimated OpenAI cost (prices in
  `src/config.ts`) is added to the user's day and to the month's free-tier
  total. When that total reaches `FREE_TIER_MONTHLY_BUDGET_USD`, free users get
  `free_tier_paused` until the 1st of next month (Israel time). Requests
  already in flight can overshoot by their own cost.

### Plans

| Plan | Audio per day | AI actions per day | Board frames per day | Free-tier budget |
|---|---|---|---|---|
| `free` (default) | 60 min | 15 | 300 | counts toward it, pauses when it is spent |
| `tester` | 1440 min | 500 | 5000 | not counted, never paused |

`tester` is for the owner's own testing. Its limits are fixed in
`src/config.ts` (no environment variables). Its estimated cost is still added
to the user's day, but not to the monthly free-tier total, so
`FREE_TIER_MONTHLY_BUDGET_USD` does not cap it. The per-minute request limits
apply to it as usual. An unknown `users.plan` value gets the free limits.

No API route or client field can set a plan. The owner sets it in the Render
Shell of the web service (the working directory is `server/`):

```bash
node scripts/set-plan.mjs <email> tester   # or: free
```

- The account must have signed in at least once. The email is matched exactly,
  ignoring case; if zero or several users match, nothing changes and the exit
  code is non-zero.
- It reads `DATABASE_URL` and `DATABASE_SSL` like the server, needs the build
  output (`npm run build`, already done on Render), and prints the old and new
  plan. The change applies from the next request; no sign-out is needed.
- Deleting the account resets the plan to `free`: signing in again creates a
  new user, so run the script again. That day's usage is given back (see
  `DELETE /v1/account`), so a former tester may already be over the free limits
  until midnight.

### Quiz question check

`POST /v1/quiz/question` generates a question, then a second call (feature
`quiz_check` in the logs) solves it from the transcript without seeing the
marked answer or the explanations. The question is returned only if the check
finds exactly one defensible option, it is the marked one, and the question is
consistent with the lecture.

- Rejected: one new question is generated and checked. Rejected again, or no
  time for a second attempt: 502 `upstream_failed`.
- The check itself fails (provider error, timeout, invalid output): a warning
  (`quiz_check_failed`) is logged and the question is returned unchecked.
- Time: all calls share 24 s, and a second attempt starts only with at least
  12 s left (`quizQuestionTime` in `src/config.ts`). The extension aborts after
  28 s.
- A rejection is logged as `quiz_question_rejected` with only the reason and
  the attempt number.
- A quiz set makes topics + normally 10 question calls (5 questions, 5 checks),
  at most 20. The cost of every successful call is recorded.

### Summary check

`POST /v1/summary` writes a summary, then a second call (feature `summary_check`
in the logs) compares it with the transcript. It first lists the relations the
summary gives a status to (`claims`: the status in the summary, the status in the
lecture, and a short quote of the lecturer), then the lines that are wrong
(`corrections`): a contradiction, a reversed relation, swapped names, or a wrong
status (known / open / assumed / proven). The server replaces or removes those
lines and leaves all others exactly as they were.

- The check never fails the request. On a provider error, a timeout, too little
  time, an invalid reply or a result with no text, `summary_check_failed` is
  logged with the cause and the original summary is returned. One invalid
  correction discards the whole reply; the maximum is 20
  (`MAX_SUMMARY_CORRECTIONS` in `src/prompts.ts`).
- Time: both calls share 65 s, the first gets at most `OPENAI_TIMEOUT_MS`, and the
  check starts only with at least 10 s left (`summaryTime` in `src/config.ts`).
  The extension aborts after 75 s.
- A completed check is logged as `summary_checked` with numbers only:
  `corrections`, `claims`, and `unresolved` (claims the summary presents as known
  or proven, which the check itself found open, assumed or unsupported, on a line
  it did not correct). The text of claims and quotes is never logged.
- `claims` only makes the model compare before it corrects; the server just counts
  them. If they are missing or malformed, the corrections still apply and the log
  line has no `claims` and `unresolved`.
- Not charged as an extra AI action; the cost of both calls is recorded.

### Smoke test against OpenAI

With the server running in one terminal:

```bash
# A 5-second test chunk from any recording:
ffmpeg -i lecture.mp3 -ss 60 -t 5 -ac 1 -ar 16000 -c:a pcm_s16le chunk.wav

node --env-file=.env scripts/smoke.mjs chunk.wav            # transcript = the chunk's text
node --env-file=.env scripts/smoke.mjs chunk.wav lecture.txt # with a longer transcript
```

Each run uses 3 AI actions plus the chunk's audio seconds from the dev user's
daily quota, and prints `/v1/usage` at the end. It asks all 5 quiz questions of
one set, on its first topic, and prints each one with its options, the marked
answer, the explanations and the response time. Rejected questions and failed
checks show in the server log (`quiz_question_rejected`, `quiz_check_failed`), and
so does the summary check (`summary_checked`, `summary_check_failed`).
Step 1b results are in `docs/server-plan.md`.

### Board capture test (2.1.0 phase A)

Sends a folder of real lecture screenshots to `POST /v1/board` and writes
`board-test-report.md` into that folder (per image: size, latency,
hasContent, kind, the full text, tokens, cost; plus totals and the projected
cost per lecture hour at 1 frame/min). Only the totals are printed. With the
server running (`npm run dev`, `DEV_AUTH_TOKEN` set in `.env`):

```bash
node --env-file=.env scripts/board-test.mjs ~/board-shots                  # sequence: previousText = last text
node --env-file=.env scripts/board-test.mjs ~/board-shots --detail low     # compare image detail
node --env-file=.env scripts/board-test.mjs ~/board-shots --no-previous    # every image on its own
node --env-file=.env scripts/board-test.mjs ~/board-shots --accumulate     # previousText = all text so far
```

Images are sent in file-name order (numbers sort naturally), must be
`.jpg/.jpeg/.png/.webp` and at most 600 KB (macOS: `sips -Z 1600 -s format
jpeg -s formatOptions 80 in.png --out out.jpg`). Each image uses one board
frame of the dev user's daily quota. Token usage and cost come from the
response's `debug` field, which only the dev token gets; with `SMOKE_TOKEN`
they show "n/a" (the server log's `ai_usage` lines still have them).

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
the `'dev'` user (used by `scripts/smoke.mjs`). Unset = disabled. It is not
set on Render (removed Dec 12, 2026); use it for local runs. Generate one with:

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
| `FREE_DAILY_BOARD_FRAMES` | `300` | Free plan: board frames (`/v1/board`) per Israel day. Not AI actions. |
| `BOARD_IMAGE_DETAIL` | `high` | OpenAI image detail for `/v1/board` (`low`, `high`, `auto`); `?detail=` overrides it for the dev token only. |
| `BOARD_REASONING_EFFORT` | `low` | `reasoning_effort` for `/v1/board` (`none`, `low`, `medium`, `high`). |
| `BOARD_MAX_COMPLETION_TOKENS` | `2000` | Output-token limit (including reasoning) for `/v1/board`. |
| `QUIZ_CHECK_REASONING_EFFORT` | `medium` | `reasoning_effort` for the check of each quiz question (`none`, `low`, `medium`, `high`). |
| `SUMMARY_REASONING_EFFORT` | `medium` | `reasoning_effort` for writing the summary (`none`, `low`, `medium`, `high`). |
| `SUMMARY_CHECK_REASONING_EFFORT` | `medium` | `reasoning_effort` for the check of each summary (`none`, `low`, `medium`, `high`). |
| `FREE_TIER_MONTHLY_BUDGET_USD` | `50` | Estimated OpenAI cost of all free users per month before the free tier pauses. |
| `RATE_LIMIT_PER_USER_PER_MINUTE` | `60` | Secured `/v1` requests per signed-in user per minute. |
| `RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE` | `20` | `POST /v1/auth/google` per client IP per minute. |
| `RATE_LIMIT_UNAUTHENTICATED_PER_IP_PER_MINUTE` | `60` | Requests that fail authentication, per client IP per minute. |
| `PROMPT_CACHE_KEY_ENABLED` | `true` | Send OpenAI a hashed per-user, per-feature `prompt_cache_key`. Set `false` if the model rejects it. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address (Render sets `PORT`). |
| `CHAT_MODEL` | `gpt-6-luna` | Model for ask, summary, quiz and board capture (needs image input). |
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
| `DELETE /v1/account` | — | `{ ok: true }`: deletes the user and (cascade) all sessions, daily usage rows and quiz sets. Today's audio seconds, AI actions and board frames are kept under the SHA-256 of the Google subject until midnight Israel time and given back if the same Google account signs in again that day, so deleting does not reset the daily quota. The monthly free-tier total is not per user and stays. Dev token: 400 `invalid_request`. |
| `POST /v1/transcribe` | raw WAV, `Content-Type: audio/wav` (mono, 16-bit PCM) | `{ ok, text, seconds }` |
| `POST /v1/ask` | `{ question, transcript }` | `{ ok, answer }` |
| `POST /v1/summary` | `{ transcript }` | `{ ok, summary }` (Markdown + LaTeX; checked before it is returned) |
| `POST /v1/quiz/topics` | `{ transcript }` | `{ ok, enoughContent, topics?, quizSetId? }` (1 action; refunded when there are no topics) |
| `POST /v1/quiz/question` | `{ quizSetId, transcript, topic, previousQuestions? }` | `{ ok, enoughContent, question?, options? }` (not an action; max 5 per set, set valid 2 h; each question is checked before it is returned) |
| `POST /v1/board[?detail=low\|high\|auto]` | `{ image, mimeType, previousText? }`: `image` plain base64 (no `data:` prefix), decoded ≤ 600 KB; `mimeType` `image/jpeg` \| `image/png` \| `image/webp`, must match the bytes; `previousText` ≤ 4000 chars | `{ ok, hasContent, kind: "slide" \| "whiteboard" \| "tablet" \| "other", text }` (1 board frame; refunded on failure or malformed model output). Text in the original language, math as LaTeX, `[unclear]` / `[unclear: …]` / `[Diagram: …]` markers, repeated slide headers/footers ignored; with `previousText`, only new content. `?detail` is honored for the dev token only. The dev token also gets `debug: { model, detail, usage, costUsd, latencyMs }`. |
| `GET /v1/usage` | — | `{ ok, plan, day, resetsAt, audio: { usedSeconds, limitSeconds }, aiActions: { used, limit }, boardFrames: { used, limit }, freeTierPaused, freeTierResetsAt? }` |

| `errorKind` | HTTP | When |
|---|---|---|
| `unauthorized` | 401 | Missing, unknown or expired session token (and not the dev token) |
| `invalid_google_token` | 401 | `/v1/auth/google`: the ID token failed verification (signature, issuer, audience, expiry, unverified email, nonce) |
| `invalid_request` | 400 | Malformed body, missing or unknown fields |
| `too_large` | 413 | Body over 1 MB, a field over its limit, audio chunk too long, board image over 600 KB |
| `unsupported_audio` | 400 | Not mono 16-bit PCM WAV |
| `unsupported_image` | 400 | `/v1/board`: the image bytes are not the declared JPEG / PNG / WebP |
| `quota_exceeded` | 429 | Daily quota used up. Adds `quota: "audio" \| "ai_actions" \| "board_frames"` and `resetsAt` (next midnight, Israel time, ISO). |
| `rate_limited` | 429 | Too many requests (see "Rate limiting"). Adds `retryAfterSeconds`; the `Retry-After` header has the same value. |
| `free_tier_paused` | 429 | Monthly free-tier budget spent. Adds `resetsAt` (1st of next month, Israel time). |
| `quiz_set_invalid` | 409 | `quizSetId` unknown / another user's, expired, or all 5 questions used. Adds `reason: "not_found" \| "expired" \| "exhausted"`. |
| `service_busy` | 503 | OpenAI rate-limited the server's account; or, on `/v1/auth/google`, Google's keys could not be fetched |
| `timeout` | 504 | OpenAI did not answer in time |
| `upstream_failed` | 502 | Any other OpenAI failure, malformed model output, or no quiz question that passed the check |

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
7. Request rate limiting (below).

### Rate limiting

An in-memory fixed-window counter (`src/rateLimit.ts`, one minute per key;
the service runs as a single instance, so each instance would count on its
own if that changes). Limits are in `src/config.ts`:

- every secured `/v1` request: 60 per minute per signed-in user (normal use is
  about 2 transcription uploads a minute plus retries and feature calls);
- `POST /v1/auth/google`: 20 per minute per client IP;
- requests that fail authentication: 60 per minute per client IP. A signed-in
  request is never counted per IP, so students behind one campus IP do not
  limit each other.
- `/health` and `GET /v1/config` are not limited: both are static (no
  database, no OpenAI call).

A refused request gets 429 `rate_limited` with `Retry-After`, before any
database quota change or OpenAI call.

**Client IP behind Render (known limitation):** `trustProxy: true` makes
`request.ip` the leftmost `X-Forwarded-For` address. Render appends to a
client-supplied `X-Forwarded-For` rather than replacing it, so a client can
choose its own key for the per-IP limits (sign-in and failed-auth requests).
Per-user limits are not affected.

To fix it, measure how many proxies Render puts in front of the app and set
`trustProxy` to that number (`request.ip` is then the address that many hops
from the right, which a client cannot forge):

1. Find your public IP (e.g. `curl https://api.ipify.org`).
2. Send `curl -H "X-Forwarded-For: 192.0.2.1"
   https://lecture-assistant-server.onrender.com/health` and look at
   `remoteAddress` in that request's Render log line. With `trustProxy: true`
   it should show `192.0.2.1` (spoofed).
3. Deploy with `trustProxy: 1` and repeat step 2. If `remoteAddress` is your
   public IP, 1 is the hop count; if it is a Render/Cloudflare address, try
   2, and so on.
4. Keep the number that gives your real IP while the spoofed header is sent,
   and update the per-IP test notes here.

## Deploy to Render

1. Render dashboard → **New → Blueprint** → pick this repository. Render reads
   `render.yaml` (repo root): a web service (Frankfurt, `0.5c-512mb` =
   Starter) built from `server/`, and a Postgres 17 database (`0.1c-256mb` =
   Basic-256mb) reachable only from the service.
2. Fill in the prompted variable `OPENAI_API_KEY` (the server's own OpenAI
   project). `DATABASE_URL` comes from the database and `GOOGLE_CLIENT_ID`
   from `render.yaml` automatically. `DEV_AUTH_TOKEN` is not used on Render.
3. Optional: to change the free-tier ceiling or the daily limits, add
   `FREE_TIER_MONTHLY_BUDGET_USD` (default 50), `FREE_DAILY_AUDIO_MINUTES` or
   `FREE_DAILY_AI_ACTIONS` in the service's Environment settings (they are not
   in `render.yaml`, so a Blueprint sync won't reset them).
4. After the deploy, the log shows `migrations_done`, and
   `curl https://<service>.onrender.com/health` returns `{"ok":true}`.
5. Smoke test against it: `SMOKE_URL=https://<service>.onrender.com` plus
   `SMOKE_TOKEN` set to a session token from a real sign-in (variables
   already in the environment take precedence over `--env-file`), then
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
  rateLimit.ts    in-memory per-user / per-IP request rate limits
  time.ts         Israel-time day / month boundaries (DST-safe)
  db/             UsageStore interface, Postgres + in-memory stores, pool, migration runner
  ai.ts           provider interfaces (chat, transcription)
  openai.ts       OpenAI implementation of the providers
  prompts.ts      prompts for every feature (moved from the extension)
  modelJson.ts    parses the model's JSON, repairing single LaTeX backslashes
  image.ts        board image checks (magic bytes)
  wav.ts          WAV header parsing / duration
  errors.ts       error response helpers
  routes/         auth (Google sign-in, logout), account deletion, transcribe,
                  chat features (ask, summary, quiz), board capture, usage
migrations/       plain SQL migrations, applied at startup
test/             unit + route tests with fake providers, the in-memory store and a
                  locally generated "Google" key pair (no calls to Google);
                  db.integration.test.ts runs only with TEST_DATABASE_URL
scripts/smoke.mjs manual end-to-end check with a real key
scripts/set-plan.mjs    sets a user's plan (tester / free), run by the owner
scripts/board-test.mjs  board capture quality / cost test on a folder of screenshots
```
