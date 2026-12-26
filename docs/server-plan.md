# Server migration plan

Living document: the decisions, numbers and step plan for moving the extension
from "user's own OpenAI key" to the owner's backend server. Read this before
working on `server/` or on the extension's AI clients. Update it when a
decision changes. Planning started Dec 1, 2026.

## Goal

Users no longer need an OpenAI API key. The extension signs in with Google and
sends every AI request to the owner's server, which calls OpenAI with the
owner's key, enforces quotas, and (later) sells subscriptions.

## Deadlines

| Date | What |
|---|---|
| **Jan 1, 2027** | Checkpoint: the server-based extension version must be submitted to the Chrome Web Store. If not, ship a client-only release that only swaps the models. Step 4 removed the direct OpenAI code, so that release must start from the commit before step 4 (names are hard-coded there in `src/background/askLectureClient.ts`, `quizClient.ts`, `summaryClient.ts`, `src/offscreen/streamUploader.ts`). |
| **Jan 14, 2027** | OpenAI shuts down `gpt-4o-mini-2024-07-18` (used by the published 1.1.0). Replacement: `gpt-6-luna`. |
| **Feb 26, 2027** | OpenAI shuts down `whisper-1` and `gpt-4o-mini-transcribe`. Replacement: `gpt-transcribe` / `gpt-live-transcribe`. |

## Decisions

1. **Billing:** the owner pays OpenAI. Free daily quota for everyone; a monthly
   subscription for more (payments come after launch).
2. **Auth:** Google sign-in only, via `chrome.identity.launchWebAuthFlow`
   with a Google OAuth client of type **Web application** (decided Dec 8,
   step 3). Not `chrome.identity.getAuthToken`: it requires the user to be
   signed in to the Chrome profile itself and is Chrome-only, while
   launchWebAuthFlow shows a normal Google account picker and also works in
   Edge and Brave. The server verifies the Google ID token and issues its own
   30-day session token.
3. **Bring-your-own-key:** removed completely from the extension.
4. **Hosting:** Render (managed platform), Frankfurt region, paid instances from
   day one (the free tier sleeps and free Postgres expires). About $13/month:
   Starter web service + Postgres Basic-256mb.
5. **Stack:** Node.js 22, TypeScript, Fastify, PostgreSQL. The server lives in
   `server/` in this repo, with its own `package.json`.
6. **Audience:** mainly students in Israel, also international users.
7. **Architecture:** the server exposes one endpoint per feature (transcribe,
   ask, summary, quiz topics, quiz question). It is never a generic OpenAI
   proxy. Prompts and model names live on the server. The transcript stays in
   the extension's local storage (unchanged) and is sent with each request.
   The server stores users, usage counters and subscriptions only: never audio
   or transcripts.
8. **Models:**
   - `gpt-transcribe`: $0.0045 per audio minute; same
     `v1/audio/transcriptions` endpoint as Whisper.
   - `gpt-6-luna`: per 1M tokens $0.10 input, $0.01 cached input, $0.50
     output. Reasoning model: use `reasoning_effort` none/low. Input above
     272K tokens costs 2x.
9. **Transcription provider:** OpenAI at launch. The server keeps transcription
   behind an interface (`server/src/ai.ts`) so a self-hosted model can replace
   it. ivrit.ai's Hebrew Whisper fine-tune (Apache-2.0) is the candidate: test
   it against `gpt-transcribe` on 2-3 real lectures after launch; switch on a
   clear Hebrew quality win or at a few hundred lecture-hours per month (needs
   a GPU; Render has none).
10. **Free quota, per user, DAILY** (owner's choice: the daily limit is the
    upsell moment, not weekly):
    - **60 transcription minutes + 15 AI actions per day.**
    - Resets at **midnight Israel time** (`Asia/Jerusalem`). Unused amounts do
      not roll over.
    - One AI action = one chat question, one summary, or **one full quiz
      practice set** (topics + up to 5 questions count as ONE action).
    - Minutes are counted from the audio duration the server measures from
      the WAV header, never from a client value.
    - When the quota runs out, the extension shows a clear message (resumes at
      midnight / subscribe to continue). The subscribe part comes with payments.
11. **Free-tier budget ceiling: $50 per calendar month**, for ALL free users
    combined. When reached, the free tier pauses until the month ends;
    subscribers are not affected. Configurable by environment variable; raise
    it once real usage data exists. The OpenAI project also gets its own
    budget alert as a second safety net.
12. **Long lectures:** proposed (not formally confirmed) that the extension
    sends only the most recent part when the transcript is over the server
    limit; the server publishes its limits at `GET /v1/config` and still
    enforces them itself.

13. **Server address** (decided Dec 12, 2026): the server stays at
    `https://lecture-assistant-server.onrender.com`; no custom domain.
14. **Account deletion** (decided Dec 12, 2026): users can delete their account
    from the options page (`DELETE /v1/account`; the button was added in step 5
    part B) or by email. Deleting does not reset the day's quota (see "Step 5
    part A").
15. **Next store version:** 2.0.0.

## Cost model (estimates, to be measured)

Assumption: one hour of Hebrew lecture ≈ 50K characters ≈ 20K tokens.

| Per lecture hour | Approx. cost |
|---|---|
| Transcription, 60 min | $0.27 |
| 10 chat questions (full transcript sent each time) | $0.025 |
| Summary | $0.004 (outdated: before the summary check, see "Summary check"; to be measured again) |
| Quiz set (topics + 5 questions) | $0.015 (outdated: before the question check, see "Quiz question check"; to be measured again) |
| **Total** | **≈ $0.31** (~85% transcription) |

The total and the figures below also predate the quiz question check and the
summary check.

A free user at the full daily quota: ≈ $3.2/month if used 10 days, ≈ $9.5 if
used every day. The $50 ceiling covers roughly 15 active free users.

## Abuse protection (cost control)

Implemented in step 1 (`server/src/config.ts`, `server/src/app.ts`):
JSON and audio bodies ≤ 1 MB; transcript ≤ 200,000 characters (~6 hours of
Hebrew at a slow pace, measured in step 1b); limits on every other field; unknown fields
rejected; model, prompt, reasoning effort and output-token limit fixed per
endpoint; audio duration measured on the server; audio chunks ≤ 30 s.

Implemented in step 2: per-user daily quotas and the monthly free-tier
ceiling (see "Step 2: what was built").

Implemented in step 5 part A: request rate limiting per user and per IP
(see "Step 5 part A: what was built").

## Step plan

| # | Step | Status |
|---|---|---|
| 1 | Server skeleton: endpoints, prompts, new models, limits, tests | ✅ done (Dec 2) — not yet run against the real OpenAI API |
| 1b | Smoke test with a real key (`server/scripts/smoke.mjs`, results below) | ✅ done (Dec 7) |
| 2 | Postgres + users + daily usage counters + quota checks + $50 ceiling + `render.yaml`; deploy to Render | ✅ done, deployed Dec 8 (https://lecture-assistant-server.onrender.com), production smoke run OK |
| 3 | Google sign-in: `identity` permission + OAuth client ("Web application" type, `launchWebAuthFlow`), server verifies Google ID tokens and issues sessions; `DEV_AUTH_TOKEN` optional | ✅ done, manual sign-in test passed Dec 10, 2026 |
| 4 | Switch the extension to the server: new API client, remove the API key and options page key field, host permission for the server domain instead of `api.openai.com`, error messages for quota / too_large / service_busy, new privacy consent text (moved here from step 5) | ✅ done, merged PR #10 (Dec 12, 2026), manual Chrome test passed Dec 12, 2026 |
| 5 | Privacy policy (`PRIVACY.md`) + store disclosures (the in-extension consent text was done in step 4), account deletion, rate limiting, version bump (2.0.0), store submission (by Jan 1) | part A done; part B done (account deletion button, rate_limited handling, policy link, 2.0.0); store submission next |
| 2.1.0 A | Board capture phase A: `POST /v1/board`, `board_frames` quota (migration 004), `scripts/board-test.mjs` feasibility test (server only) | code done Dec 16, 2026 (branch `board-a-feasibility`); real-screenshot test Dec 17, 2026: 13/13 ok, prompt fixed (see the phase A section) |
| 2.1.0 B | Board capture phase B (extension): B1 silence detection (skip silent audio, "no sound" notice); B2 board frames from tabCapture into the transcript behind an internal switch; B3 consent, options, `PRIVACY.md`, store disclosure, version bump | B1 done (branch `board-b1-silence`); B2 merged (PR #17); B3 code done Dec 18, 2026 (branch `board-b3-release`): consent V2, "Read slides and board" switch, `PRIVACY.md`, 2.1.0; store disclosure and manual test next |
| Quiz accuracy | Quiz prompt rules and a check of every question before it is returned (server only) | code done Dec 24, 2026 (branch `quiz-accuracy`); real-key smoke run and cost measurement next |
| Summary accuracy | Summary prompt accuracy rules and a check of every summary before it is returned (server only) | code done Dec 25, 2026 (branch `summary-accuracy`); real-key run and cost measurement next |
| later | Payments (check which providers support an Israel-based merchant), paid-tier fair-use cap (~30 h/month proposed) and price, longer audio chunks / Opus, ivrit.ai test | — |

### Step 1b checklist (first real run)

- [x] `gpt-6-luna` accepts `reasoning_effort` + `max_completion_tokens` on Chat
      Completions (no 400). If not, adjust `server/src/openai.ts`.
- [x] `gpt-transcribe` returns Hebrew text for a 5 s chunk.
- [x] `ai_usage` log lines: tokens per hour of Hebrew transcript (calibrate
      `MAX_TRANSCRIPT_CHARS` and the cost model); `cachedPromptTokens` > 0 on
      repeated questions.
- [x] OpenAI usage dashboard: is a 5 s chunk billed as 5 s or rounded up? If
      rounded, lengthen the extension's chunks (`BUFFER_DURATION_SECONDS` in
      `src/offscreen/audioCaptureController.ts`; Whisper-style models also
      prefer longer windows, up to ~30 s).

#### Results

- **2026-12-04 (English):** all endpoints HTTP 200, no code changes, request
  parameters accepted. ~3.7 chars/token. `cachedPromptTokens` 0 because every
  prompt was under 1024 tokens.
- **2026-12-07 (Hebrew, 6:56 min recording, 14 × 30 s chunks, 3,700 chars):**
  all calls HTTP 200, no `ai_error`, no code changes.
  - Latency: transcribe 30 s chunk 1.2–3.4 s, 5 s chunk ~0.85 s; ask 1.6–2.4 s;
    summary 5.7–7.7 s; quiz topics 1.3–1.4 s; quiz question 2.8–3.6 s.
  - Hebrew transcription is good (math terms and notation correct). Errors are
    minor: occasional misspellings (e.g. "לסרטט", "שקופל") and garbled words or
    repeated words at 30 s chunk boundaries.
  - Hebrew ≈ **2.6 chars/token** (ask prompt 1,794 tokens with the 3,700-char
    transcript vs 391 with a 50-char one). At this lecture's pace
    (~32,000 chars/hour) that is **~12,300 prompt tokens per lecture hour**.
    `MAX_TRANSCRIPT_CHARS` = 200,000 is therefore ~6 h at this pace (the config
    comment says ~4 h); a faster speaker means fewer hours.
  - Caching works: on the repeated run `cachedPromptTokens` was 1,791 / 1,841 /
    1,633 of 1,794 / 1,844 / 1,636 (ask / summary / quiz topics). Quiz questions
    were cached only when the whole prompt was identical (same topic: 1,895 of
    1,898); with a different topic it was 0 in two tries, although the ~1,850
    token prefix up to the topic is identical.
  - Ask, summary, quiz topics and quiz questions all answered in Hebrew.
- **2026-12-07 dashboard:** day spend $0.04 vs ≈$0.036 expected if billed per
  second and ≈$0.076 if every request were rounded up to a minute, so billing
  is per second with no rounding. The extension should still move to ~30 s
  chunks in step 4 (fewer chunk-edge transcription errors).

### Step 2: what was built

- **Database:** Postgres via `pg` (no ORM). Plain SQL migrations in
  `server/migrations/NNN_name.sql`, applied at startup by
  `server/src/db/migrate.ts` (`schema_migrations` table, one transaction per
  file, `pg_advisory_lock` against parallel instances). `DATABASE_URL`
  required; `DATABASE_SSL` optional (off; `true` / `no-verify`).
- **Tables:** `users` (id uuid, google_sub unique, email null, plan default
  'free', created_at); `daily_usage` (PK user_id + day, day = Israel date,
  audio_seconds numeric(12,3), ai_actions int, est_cost_usd numeric(14,8));
  `monthly_spend` (month = 1st of the Israel month, free_tier_cost_usd);
  `quiz_sets` (id uuid, user_id, created_at, questions_used). No transcripts,
  audio or prompts.
- **Data access:** `UsageStore` interface (`server/src/db/store.ts`) with
  `PgUsageStore` and an in-memory store for route tests.
- **Users:** until step 3 the dev token maps to the user with google_sub
  `'dev'`; `server/src/auth.ts` is the only place that resolves the user.
- **Quotas** (`server/src/quota.ts`): before the OpenAI call, one atomic
  `INSERT … ON CONFLICT DO UPDATE … WHERE used + n <= limit` reserves the
  measured audio seconds or 1 action; refunded if the call fails or returns
  nothing usable. Errors: `quota_exceeded` (429, `quota`, `resetsAt` = next
  Israel midnight).
- **Quiz set = 1 action:** `/v1/quiz/topics` reserves it and returns
  `quizSetId` (refunded, no set, when there are no topics).
  `/v1/quiz/question` requires `quizSetId` and atomically takes one of 5 slots
  if the set is the user's and < 2 h old; otherwise 409 `quiz_set_invalid`
  with `reason` (not_found / expired / exhausted). A failed question gives the
  slot back.
- **Free-tier ceiling:** before each call a free user is refused with
  `free_tier_paused` (429, `resetsAt` = 1st of next Israel month) when the
  month's free-tier spend ≥ `FREE_TIER_MONTHLY_BUDGET_USD`. After a successful
  call the estimated cost (audio seconds × price; tokens × price with cached
  input at the cached rate) is added to the day and the month in one
  transaction. Requests in flight can overshoot by their own cost (accepted).
- **Plans:** `free` (default) and, since Dec 24, 2026, `tester` for the
  owner's own testing: 1440 audio minutes, 500 AI actions and 5000 board frames
  per day (fixed values), `countsTowardFreeTierBudget: false`. Set only with
  `server/scripts/set-plan.mjs` in the Render Shell; no API route can set a
  plan, and deleting the account resets it to `free`. Limits per plan in
  `server/src/config.ts`; a paid plan gets its own limits and
  `countsTowardFreeTierBudget: false`.
- **`GET /v1/usage`:** today's usage and limits, `resetsAt`, `freeTierPaused`
  (no costs).
- **Prompt caching:** chat requests send `prompt_cache_key` = hash of user id
  + feature (`PROMPT_CACHE_KEY_ENABLED`, default true). To verify in the next
  real-key smoke run (two questions on different topics of one set).
- **Deploy:** `render.yaml` at the repo root (web service `0.5c-512mb` =
  Starter, Postgres 17 `0.1c-256mb` = Basic-256mb, Frankfurt, internal-only
  database). Owner deploys via Blueprint; checklist in `server/README.md`.
- **Not in step 2:** per-user / per-IP request rate limiting (since done).

#### Results

- **2026-12-07 real-key smoke run (step-2 code):** all endpoints HTTP 200,
  `prompt_cache_key` accepted (no 400), quizSetId flow and `/v1/usage` OK.
  Quiz questions still got `cachedPromptTokens` 0 on both questions (1,899 and
  1,908 prompt tokens) despite the correct layout (static system prompt,
  transcript, then topic). Decision: leave it (≈ $0.005 per quiz set on a 1 h
  lecture) and keep `PROMPT_CACHE_KEY_ENABLED=true`.

- **2026-12-08 deploy:** deployed via Render Blueprint "lecture-assistant"
  (web service `lecture-assistant-server`, database `lecture-assistant-db`,
  dedicated OpenAI project key) at
  `https://lecture-assistant-server.onrender.com`. Production smoke run: HTTP
  200 for every endpoint.

### Step 3: Google sign-in

**Public values** (not secrets; in the code and `render.yaml`):

| What | Value |
|---|---|
| Web OAuth client ID | `1053094188234-bcmjo0i892p3t6h4nmmed331bf508m4i.apps.googleusercontent.com` |
| Redirect URI registered in Google | `https://cjjakhigegkmijjjjjiidgfgdnkaigei.chromiumapp.org/` (= `chrome.identity.getRedirectURL()`) |
| Chrome Web Store item ID | `cjjakhigegkmijjjjjiidgfgdnkaigei` |
| Manifest `"key"` | the store item's public key; keeps the unpacked dev build on the same ID (so the redirect URI matches) |

The Google app is in **Testing** mode: only listed test users can sign in.
Moving it to production is part of step 5.

**What was built:**

- **Server:** `POST /v1/auth/google { idToken, nonce }` (public, body ≤ 8 KB,
  token ≤ 4096 chars, nonce 16–128 chars). Local verification with `jose`
  and Google's cached JWKS (`server/src/google.ts`, injectable so tests use a
  local key pair): signature (RS256), `iss`, `aud` = `GOOGLE_CLIENT_ID`,
  `exp`, `email_verified === true`, `nonce`. Failure: 401
  `invalid_google_token` (only the reason is logged); Google's keys
  unreachable: 503 `service_busy`. Success: user upserted by `google_sub`
  (email updated), the user's expired sessions deleted, a session created;
  returns `{ ok, sessionToken, expiresAt, email }`.
- **Sessions** (migration `002_sessions.sql`): 32 random bytes (base64url);
  only the SHA-256 is stored; 30 days (`SESSION_TTL_DAYS`). The auth hook
  (`server/src/auth.ts`) resolves `Bearer <token>` with one SELECT (session by
  hash, unexpired, JOIN users): no write per request (step 2's per-request
  upsert is gone). `POST /v1/auth/logout` deletes the current session.
- **Dev token:** `DEV_AUTH_TOKEN` is optional (unset = disabled; ≥ 32 chars
  when set). Removed from Render on Dec 12, 2026, and from `render.yaml` in
  step 5; still supported for local smoke tests.
  `scripts/smoke.mjs` also accepts `SMOKE_TOKEN` (a real session token).
- **Extension:** `manifest.json` gets `"key"`, the `identity` permission and
  the server host permission (`api.openai.com` stays until step 4; version
  unchanged, development build only). `src/config/server.ts` (server URL,
  client ID); `src/background/serverAuth.ts` (sign-in with nonce + state,
  session in `chrome.storage.local`, sign-out, status with `/v1/usage`);
  messages `AUTH_SIGN_IN` / `AUTH_SIGN_OUT` / `AUTH_STATUS`, accepted only
  from the options page. Options page: "Account" section (Google sign-in,
  email, today's usage, sign-out) above the unchanged API-key section. The AI
  clients still use the user's API key (step 4 switches them).
- **Not in step 3:** cleanup of expired sessions of users who never sign in
  again (small; add a periodic delete if the table grows), rate limiting of
  `/v1/auth/google` (since done).

**Testing sign-in locally:** see "Testing sign-in locally" in the root
`README.md`.

### Step 4: what was built

**Status:** ✅ done, merged PR #10 (Dec 12, 2026), manual Chrome test passed
Dec 12, 2026.

**`DEV_AUTH_TOKEN`:** removed from Render on Dec 12, 2026. The server still
treats it as optional (unset = disabled); `render.yaml` kept the declaration
until step 5 part A removed it.

- **Server client** (`src/config/serverClient.ts`): used by the background and
  the offscreen document, each with its own way to read the session token. It
  validates every response and never throws. Local error kinds next to the
  server's own: `not_signed_in`, `network`, `request_failed`. Timeouts: 75 s for
  transcribe and summary, 28 s for the rest. Ask, summary and quiz are never
  retried automatically.
- **Session token:** the offscreen document requests it per call
  (`GET_SESSION_TOKEN`, offscreen sender only). On a 401 it reports only the
  token's SHA-256 (`SESSION_REJECTED`); the session is cleared only if it still
  holds that token.
- **Summary:** fetched in the offscreen document, because Chrome stops a service
  worker whose fetch takes over 30 s. It therefore needs an active capture.
- **Audio:** chunks of 117 × 4096 samples (29.95 s, 958,508 bytes) at 16 kHz;
  at other sample rates the 30 s and 1 MiB limits both apply. Uploads are
  sequential with 2 retries (2 s, 6 s) and at most 10 waiting chunks. Used-up
  quota stops uploads until `resetsAt`, or until another account signs in.
- **Lecture sessions:** audio is tagged with the session id when it is buffered.
  A lecture change or a stop discards unsent audio. Late transcripts, answers
  and summaries of a previous lecture are rejected.
- **Different lecture while recording:** capture pauses before the user is
  asked, and audio buffered since the new video started is dropped. Earlier
  audio of the recorded lecture is held. Confirming starts a new session (old
  transcript and held audio deleted). Declining shows a notice; capture resumes
  by itself when the original lecture plays again (`resumeOnly` start request,
  which never asks and never starts a session). Also detected: a YouTube
  address that changes after playback began, a page that replaces the recorded
  video element, and a page load with another video already playing. Another
  video that plays by itself next to the recorded one is ignored (it may be an
  ad or a preview).
- **Before ask, summary and quiz topics:** buffered audio (≥ 3 s) is transcribed
  first, waiting at most 5 s.
- **Long lectures:** decision 12 is implemented: the most recent part is sent,
  cut at a word boundary, using the limits from `GET /v1/config`.
- **Quiz:** `quizSetId` is sent with every question. "New questions" starts a new
  set (one more action). Reopening the panel does not request topics again.
- **Signed out in the quiz or summary panel:** the sign-in prompt also has "Try
  again", which repeats the request after signing in.
- **Worker restarts:** with 30 s chunks the service worker is often stopped
  between chunks, so handlers wait for the stored transcript to load, and the
  "banner already shown" state is in `chrome.storage.session`.
- **Consent and sign-in:** both are required to start capture. The consent has a
  new key (`privacyConsentServerV1`) because the data flow changed; withdrawing
  it stops an active capture. The old API key and consent are deleted on update.
  (2.1.0 replaced it with `privacyConsentServerV2`, see "Phase B3".)

**Manual test checklist** (unpacked build, see the root `README.md`):

- [ ] Signed out or no consent: the toolbar icon opens the options page.
- [ ] A lecture longer than 2 minutes: text arrives in order, also while the
      service worker is inactive.
- [ ] Chat, summary (over 30 s if possible) and a full quiz, then "New questions".
- [ ] YouTube, switch to another video while recording, and confirm: the old
      transcript is cleared and only the new video is transcribed.
- [ ] The same, but decline: the notice appears, the panels show "Paused", and no
      text from the new video is added. Return to the first video: the notice
      disappears and transcription continues without a question.
- [ ] The same on a course site that is not YouTube, and with autoplay to the
      next video.
- [ ] An ad in the middle of a YouTube lecture does not trigger the question.
- [ ] Signed out, open the quiz and the summary: sign in from the prompt, return
      to the tab, click "Try again": it works without reopening the panel.
- [ ] Sign out while recording: one sign-in banner; sign in again: it resumes.
- [ ] Withdraw consent while recording: capture stops.
- [ ] Low quota: the messages and the reset time are correct.

### Step 5 part A: what was built

Server and docs only; the options page and `manifest.json` are untouched
(part B, after the options redesign).

- **Account deletion** (`DELETE /v1/account`, `server/src/routes/account.ts`,
  migration `003_deleted_account_usage.sql`): deletes the users row; sessions,
  daily usage and quiz sets go by `ON DELETE CASCADE`; `monthly_spend` (an
  aggregate) stays. Today's audio seconds and AI actions are kept in
  `deleted_account_usage`, keyed by the SHA-256 of `google_sub` (no email, no
  user id), and moved back into `daily_usage` when the same Google account
  signs in again that Israel day; rows of past days are deleted at the next
  deletion or sign-in. The dev-token user cannot be deleted (400).
- **Rate limiting** (`server/src/rateLimit.ts`, limits in `config.ts`): an
  in-memory fixed window of one minute per key (single Render instance).
  60 secured requests per user; 20 sign-ins per IP; 60 per IP for requests
  that fail authentication. Signed-in requests are never counted per IP
  (shared campus IPs). `/health` and `GET /v1/config` are static and not
  limited. Answer: 429 `rate_limited` with `Retry-After` and
  `retryAfterSeconds`.
- **Known limitation (client IP):** `trustProxy` stays `true`, which takes the
  leftmost `X-Forwarded-For` address. Render appends to a client-sent
  `X-Forwarded-For`, so the per-IP limits (they apply only to unauthenticated
  requests: sign-in and failed authentication) can be bypassed by spoofing
  the header. Signed-in limits are per user and unaffected. Fix later: measure
  Render's hop count (steps in `server/README.md`, "Rate limiting") and set
  `trustProxy` to that number.
- **Extension and 429 `rate_limited`:** handled in part B (below).
- `render.yaml`: `DEV_AUTH_TOKEN` entry removed.
- `PRIVACY.md` rewritten for the server version (Dec 12, 2026).

### Step 5 part B: what was built

Extension only; no server changes.

- **Delete account** (options page, signed-in card): a quiet red "Delete
  account" button opens a confirmation inside the card ("Delete" / "Cancel").
  The page sends `AUTH_DELETE_ACCOUNT`, which the background accepts only from
  the options page; `ServerAuth.deleteAccount()` calls `DELETE /v1/account`
  through `serverClient.ts`. On success, or on 401 (the session is already
  gone), the local session is cleared, any active capture stops and the
  stored transcript and chat are deleted; the page shows the signed-out view
  with "Your account was deleted." On failure the session is kept and the
  error is shown under the confirmation. The privacy consent is not changed.
- **429 `rate_limited`:** a known error kind; `retryAfterSeconds` (a positive
  finite number) is kept on the failure. Chat, summary and quiz show "Too
  many requests. Please wait N seconds and try again." and are not retried.
  A transcription chunk waits `retryAfterSeconds` (default 10 s, at most
  60 s) and is sent again, up to 3 times (counted apart from the other
  retries), then the error is reported as before. A lecture-session change
  ends the wait at once; the queue cap still applies.
- Privacy Policy link: `github.com/menahemelbaz/ai-lecture-assistant`.
- `manifest.json` version 2.0.0; build ZIP `lecture-assistant-2.0.0.zip`
  (git-ignored).

**Still to do:** store listing disclosures, Google consent screen to
production, store submission (by Jan 1).

## 2.1.0 board capture — Phase A

Server only, a feasibility test: can `gpt-6-luna` read lecture boards
(slides, handwritten whiteboards, often Hebrew + math, tablet writing) from
one video frame well and cheaply enough? The extension is unchanged; phase B
(frame capture in the extension, privacy policy, store disclosure) comes
only if the test results are good.

**Endpoint** (`server/src/routes/board.ts`): `POST /v1/board`, secured and
rate-limited like every `/v1` route.

- Body `{ image, mimeType, previousText? }`: `image` plain base64 (no `data:`
  prefix), decoded ≤ 600 KB (`limits.maxBoardImageBytes`; the route's
  `bodyLimit` allows for base64 overhead); `mimeType` `image/jpeg` |
  `image/png` | `image/webp`, checked against the magic bytes
  (`server/src/image.ts`); `previousText` ≤ 4000 chars.
- Errors: 400 `invalid_request` (missing / unknown fields, unsupported
  mimeType, not base64), 400 `unsupported_image` (bytes ≠ declared type), 413
  `too_large` (image or previousText over the limit); quota, rate and
  upstream errors as elsewhere.
- Optional `?detail=low|high|auto` overrides `BOARD_IMAGE_DETAIL` for the dev
  token only (the test script); every other request uses the config value
  (since phase B2).
- Model: the chat model with image input (`ChatMessage.content` now also
  accepts content parts: text + `image_url` with a data: URL and `detail`;
  text features unchanged). JSON mode, `prompt_cache_key` per user +
  "board", static system prompt first.
- Response `{ ok, hasContent, kind: "slide" | "whiteboard" | "tablet" |
  "other", text }`, normalized (unknown kind → other; no content → empty
  text). Malformed output → 502 `upstream_failed`, frame refunded (the
  billed cost still counts). The dev token also gets `debug` (model,
  detail, token usage, cost, latency) for the test script.
- Prompt (`buildBoardMessages`): original language, never translate; math in
  LaTeX; keep structure and RTL reading order; ignore people, room, player
  UI, captions, watermarks, webcam overlays; never guess (`[unclear]`);
  diagrams as `[Diagram: ...]`; with previousText only new content.
  Since the Dec 17 test also: never substitute a plausible word, number or
  symbol (handwriting, Hebrew); partial words keep the visible letters
  (`פותר[unclear]`); no correcting or completing; digits vs similar letters
  (5/S, 0/O, 1/l); unreadable regions get a marker
  (`[unclear: body text not readable]`), nothing readable → hasContent
  false; repeated slide furniture (course / lecturer / copyright headers and
  footers, slide numbers, logos, watermarks) ignored, slide titles kept.
  The system prompt stays static.
- Never stored or logged: the image or the extracted text. The `ai_usage`
  log line has image bytes, mimeType, detail, previousText length, kind,
  hasContent, text length, token usage, cost and latency.

**Quota:** a separate daily counter `board_frames` (migration
`004_board_frames.sql` adds it to `daily_usage` and to
`deleted_account_usage`; account deletion keeps and restores it like the other
counters). `FREE_DAILY_BOARD_FRAMES` = 300 (5 hours at 1 frame/min). A board
frame is NOT an AI action. Reserve 1 before the call, refund on failure;
`quota_exceeded` has `quota: "board_frames"`. The cost goes into `est_cost_usd`
and the monthly free-tier spend. `GET /v1/usage` adds `boardFrames: { used,
limit }`.

**Config** (env, defaults): `FREE_DAILY_BOARD_FRAMES` 300,
`BOARD_IMAGE_DETAIL` high, `BOARD_REASONING_EFFORT` low,
`BOARD_MAX_COMPLETION_TOKENS` 2000. Not in `render.yaml` (code defaults apply,
like the other limits).

**Test script:** `server/scripts/board-test.mjs <folder> [--detail
low|high|auto] [--no-previous | --accumulate]` (usage in `server/README.md`).
Writes `board-test-report.md` into the image folder.

**Test results (Dec 17, 2026, owner):** `scripts/board-test.mjs` on 13 real
screenshots, detail `high`, 1280 px JPEG q80, reasoning effort `low`.

- 13/13 succeeded. The 2 frames without a board correctly returned
  `hasContent=false`. English slides, LaTeX and code were clean.
- Cost ≈ $0.0004 per frame (≈ $0.00023 for an empty frame), ≈ $0.023 per
  lecture hour at 1 frame/min. Average latency 3.8 s.

**Findings and prompt fixes (Dec 17, `buildBoardMessages` in
`server/src/prompts.ts`; tests in `server/test/board.test.ts`):**

1. Hebrew handwriting: the title "פותרים את הבעיה מהשורש - mode 53" came
   back as "פותחים את הקופסה מהשורש - mode S3": an unsure word was replaced
   by a different, plausible-looking one, and a digit was read as a letter.
   Fix: never substitute a plausible word / number / symbol; keep the
   visible letters and mark the rest `[unclear]` (e.g. `פותר[unclear]`); do
   not correct, complete or translate; tell digits from similar letters
   (5/S, 0/O, 1/l, 2/Z, 8/B).
2. A very low-quality video frame returned only the slide title; the
   unreadable body was dropped silently. Fix: a region that clearly holds
   text or math that cannot be read gets a marker such as
   `[unclear: body text not readable]`; if nothing is readable,
   `hasContent=false` as before.
3. A repeated slide footer ("Parameterized Algorithms © <lecturer>") was
   extracted as content; in a lecture it would be appended to the transcript
   again and again. Fix: ignore repeated slide furniture (headers / footers
   with course name, lecturer name, copyright; slide / page numbers;
   university / course logos; watermarks). Slide titles and real content stay.

Not yet re-run on the same screenshots after the fix (owner).

**Decisions (Dec 17, 2026):**

- Keep `BOARD_IMAGE_DETAIL=high`, `BOARD_REASONING_EFFORT=low`,
  `FREE_DAILY_BOARD_FRAMES=300`.
- Tablet writing is not yet tested.

**Open questions:**

- [x] Cost per frame and per lecture hour at 1 frame/min; latency (above).
- [x] Does it ignore the lecturer and player UI? Yes on the no-board frames.
- [ ] Hebrew handwriting after the prompt fix (re-run the test).
- [ ] Tablet writing.
- [ ] Does previousText suppress repeats (same board, lecturer in front)?
- [ ] `high` vs `low` detail and `none` / `medium` reasoning (only if the
  re-run still shows quality problems).

**For phase B (extension):**

- [x] Restrict the client `?detail` override: dev token only (B2).
- [x] Frame resolution and JPEG quality (B2): width ≤ 1920 px (never
  upscaled), q0.8; over 600 KB → q0.6, then 1280 px.
- [x] Update `PRIVACY.md` (board frames sent to the server and OpenAI, not
  stored) — B3.

## 2.1.0 board capture — Phase B2 (extension)

Since B3 on with consent and the user's switch (see "Phase B3"); the B2
release flag and its `boardCaptureDev` override are gone. Dev frame preview:
`chrome.storage.local.set({ boardDebugFrames: true })` logs every sent frame as
an image (with size and reason) in the offscreen console.

**Decision:** frames come only from tabCapture (the capture already used for
audio), on every site. The `<video>` element is never drawn (often
cross-origin). Only the video's rectangle, cropped locally, is sent.

**Flow:**

- Offscreen: one `getUserMedia` call for audio + tab video (max 3840×2160,
  ≤ 2 fps). If it fails, audio alone exactly as before; board capture is off
  for that capture. The actual track size is logged with `console.info`.
- Content (`src/content/boardState.ts`, top frame): while the recorded video
  is tracked, every 2.5 s while playing and at once on play / pause / seek /
  rate change / fullscreen / visibility (scroll and resize after 250 ms)
  sends `BOARD_STATE`: the picture's rectangle inside the viewport (CSS px,
  letterbox bars removed), viewport size, devicePixelRatio, currentTime,
  playbackRate, paused, visibility, and the rectangles of the extension's own
  rendered UI over the video (the buttons, panels and error banner
  themselves, not wrappers; painted only: `checkVisibility`, or an ancestor
  walk before Chrome 121; clipped, ≤ 10; in element fullscreen only UI
  inside the fullscreen element counts). With `boardDebugFrames`, the page
  console logs each masked element. Also sent while paused and right
  before ask / summary / quiz topics, so a panel that just opened is masked.
- Background: accepts `BOARD_STATE` only from the top frame of the active
  capture tab of the current session (finite numbers, ≤ 10 UI rectangles),
  and forwards it to the offscreen document with the session id
  (`BOARD_STATE_INTERNAL`).
- Offscreen watcher (`src/offscreen/boardWatcher.ts`), revised after the
  first real test (Dec 18, 2026): every 2.5 s, if the state is < 6 s old,
  playing, visible and ≥ 50 % of the video in view: crop (the viewport is
  fitted into the track like `object-fit: contain`: one scale, centered,
  black bars; mapping logged when it changes), paint our UI black (skip only
  if it covers > 40 %), 128×72 grayscale thumbnail. Change = fraction of
  16×9 grid cells whose mean difference (after removing the median
  brightness shift) exceeds 0.03; masked cells are not compared. Calm
  (≤ 0.08) for 4 s → keep a JPEG crop as "pending" (always the latest stable
  picture). Send rules: big change (≥ 0.25 vs pending) → the pending frame,
  i.e. what was there before (may skip the 20 s gap, max 3 per 60 s);
  gradual writing (≥ 0.1 vs the last sent, ≥ 60 s since it); no stable
  picture in a minute (moving lecturer) → the calmest picture of that
  minute if ≥ 0.1 vs the last sent; the first stable picture of a session
  at once; on pause; min 20 s between sends; after 5 readings in a row
  without content, 3 min between sends until one has content; a frame
  ≤ 0.03 from the last sent is not sent. At most one encode per check.
  Last clean frame: the newest crop with no UI masked (reused from pending /
  calmest encodes, else encoded ≤ every 10 s while calm and unmasked). When
  our UI is over the video (e.g. the chat panel while asking), a clean frame
  ≤ 3 min old whose unmasked cells match (≤ 0.03) is used instead: for the
  pending and calmest pictures, the pause and flush sends ("flush (clean
  frame)") and the on-screen match. For choosing the calmest picture, masked
  cells count as changed.
  Snapshot before a panel: opening the chat, summary or quiz panel first
  sends `BOARD_SNAPSHOT` (same checks as `BOARD_STATE`, fresh page state);
  the offscreen document draws the board at once, replies, then encodes it
  ("preOpenFrame"; the panel waits ≤ 300 ms). Flush with our UI over the
  video: the preOpenFrame (≤ 3 min old) is sent as "flush (before panel)";
  if the visible cells changed ≥ 0.1 since, the current masked frame follows
  as "flush (masked)" (the uploader keeps both). The on-screen line names the
  preOpenFrame's chunk unless the visible part changed ≥ 0.25. Without a
  snapshot, the last clean frame rule applies.
  UI rectangles carry a kind: "panel" (`.la-panel`) or "control" (main
  button, action buttons, error banner). Both are painted black, but only
  panels count as "our UI over the video": controls (e.g. the main button
  inside a fullscreen player) do not block the snapshot, a frame with only
  controls masked is clean, and only panel cells count as changed in the
  calm score.
  Panels are masked from the moment they open (fixed Dec 25, 2026; a real
  transcript had a [Board] chunk with our own summary panel): the page reports
  its state right after a panel is shown, during a drag (≤ every 200 ms), after
  it and on close, and ignores opacity for panels (the opening animation starts
  at 0). After a snapshot the regular checks wait for the next page state, then
  1 s after any panel change (the track runs at ≤ 2 fps); a frame begun before
  the change is dropped. The flush never waits, but masks a panel's previous
  place for that second. A snapshot request older than 300 ms (`sentAt`) is not
  drawn, since the panel is already open.
- Uploader (`src/offscreen/boardUploader.ts`): one request at a time, only
  the newest frame waits; `previousText` = last ≤ 4000 chars of board text
  added this session. New text (deduped: normalized text already added, or
  only `[unclear…]` markers, is skipped) goes to the background as
  `BOARD_TEXT`, which appends `[Board m:ss]\n<text>` (h:mm:ss from one hour)
  with the session check. Board chunks stand on their own lines in the
  transcript. `quota_exceeded` / `free_tier_paused` stop board frames until
  `resetsAt`; other errors drop the frame. No banner, no retry, audio
  unaffected.
- Flush: `FLUSH_AUDIO_INTERNAL` runs the audio flush (≤ 5 s) and the board
  flush in parallel (background bound 12 s). The board flush looks at the
  screen now (also when paused); if it differs from the last sent frame
  (≥ 0.1) it sends the matching pending frame or a fresh crop (no 20 s gap,
  3/min cap), then waits ≤ 10 s for the reading. No upload → no wait.
- On screen now: the offscreen document remembers the `[Board m:ss]` chunk of
  the last sent frame with text (a repeated text maps to its existing chunk)
  and, if the screen still matches that frame (< 0.25 changed), returns it.
  Ask, summary and quiz topics get one final line, not stored:
  `[On screen now at video time m:ss: Board m:ss]` (or without the board
  part). No request schema change. Quiz questions get no line (no flush).
- Server: the summary, ask and quiz prompts explain the `[Board mm:ss]`
  lines and the final `[On screen now …]` line ("this", "the formula below"
  usually mean that board text; never mention the markers).

**First real test (Dec 18, 2026, production server):** pipeline works end to
end. Found: a moving lecturer kept the old mean-difference measure above the
stable limit (first send at 415 s); fullscreen was always skipped (our UI was
counted although not rendered); half-screen crops were wrong (letterboxed
track mapped with separate x/y scales). Fixed as described above.

**Open (owner's manual test):** the revised thresholds on real slides and
whiteboards, the crop in half screen / fullscreen (with `boardDebugFrames`),
frames per lecture hour and their cost.

## 2.1.0 board capture — Phase B3 (release)

**Decisions (owner, Dec 18, 2026):**

- One new consent for everyone: `privacyConsentServerV2` (key in
  `src/config/privacy.ts`, used by the background, the options page and
  `src/config/board.ts`) covers audio and pictures of the video.
  `privacyConsentServerV1` is in `OBSOLETE_STORAGE_KEYS` (removed on install /
  update), so 2.0.0 users accept again. Clicking the action without consent
  or session opens the options page, as before. A capture restored after a
  worker restart, and every resume (`START_RECORDING`), is ended if the
  consent is missing; withdrawing it stops capture as before.
- User switch "Read slides and board" (options page, signed-in view, under
  the consent; disabled without consent): `boardCaptureEnabled` in
  `chrome.storage.local`, missing = on. `isBoardCaptureEnabled()` = consent
  and switch not `false`.
- Off during a capture: the background sends `STOP_BOARD_CAPTURE_INTERNAL`;
  the offscreen document detaches the watcher, drops waiting frames, discards
  the reading of an upload already running, and stops and removes the video
  track (audio untouched). `BOARD_STATE` / `BOARD_SNAPSHOT` are rejected.
- On during a capture: the tab's video is requested only when capture is
  armed (action click), so it applies from the next capture started with the
  action button; resume and a new lecture in the same capture keep the stream.
- No board-frames meter on the options page.
- Version 2.1.0 (manifest and root `package.json`); no new permissions.

## Quiz question check (Dec 24, 2026)

Server only; the API, the database, quotas and the extension are unchanged.

**Why:** in a real test on a complexity-theory lecture, a question asked which
step of a proof was wrong although all four options were valid, and marked what
the lecturer had written as the wrong one. The fourth question angle asked for
a wrong statement or step, so the model invented one.

- **Prompt** (`buildQuizQuestionMessages`): the fourth angle now asks why a step
  or condition is needed or holds; the second asks for a calculation only on
  computational topics. New rules: the lecture is the reference, no "which is
  wrong" questions, exactly one defensible option, options of similar length and
  detail, no references to options by letter or position.
- **Check** (`buildQuizCheckMessages`, feature `quiz_check`): a second call
  solves the question without seeing the marked answer or the explanations.
  Accepted only if exactly one option is defensible, it is the marked one, and
  the question is consistent with the lecture.
- **Rejected:** one new question is generated and checked; if that fails too,
  the slot is refunded and the answer is 502 `upstream_failed`. If the check
  itself fails (provider error, timeout, invalid output), a warning is logged
  and the question is returned.
- **LaTeX in the model's JSON** (`parseModelJson`, `server/src/modelJson.ts`):
  the model sometimes writes one backslash, so JSON read `\nsubseteq` as a
  newline and the negation was lost. Single backslashes are now repaired before
  parsing (quiz question, check, topics and board reading), and the question
  prompt asks for two.
- **Quota:** one request uses one slot of the set, however many calls it makes.
- **Settings** (`config.ts`): effort `medium` (`QUIZ_CHECK_REASONING_EFFORT`),
  4000 output tokens. All calls of a request share 24 s; a second attempt needs
  at least 12 s left (the extension aborts after 28 s).
- **Calls per set:** topics + normally 10 question calls, at most 20. The old
  $0.015 per set is outdated until it is measured again.

**Open:**

- [ ] Real-key smoke run (`scripts/smoke.mjs` prints the full set): question
      quality, response times, how often questions are rejected.
- [ ] Cost per set.
- [ ] Whether `medium` effort fits in 4000 output tokens on a long lecture
      (otherwise `quiz_check_failed` is logged and questions go unchecked).

## Summary check (Dec 25, 2026)

Server only; the API, the database, quotas and the extension are unchanged.

**Why:** a real summary of a complexity-theory lecture called "PC ⊆ PF" a known
inclusion and "PF ⊆ PC" an open question, then correctly said that the lecture
proves "PC ⊆ PF if and only if NP ⊆ P". The names sound alike, so either the
transcript was misheard or the model swapped them, and nothing checked it.

- **Prompt** (`buildSummaryMessages`): a new accuracy section. The transcript may
  contain misheard names; check the direction and sides of every relation and the
  status of every claim (known, proven, assumed, open); no contradictions; a part
  that was announced but not reached is only named as still to come.
- **Board text is not proof** (changed Dec 25, 2026; the first version preferred
  the board over speech). On a real lecture the summary still called "PC ⊆ PF"
  known: one [Board] reading held the bare formula, although the lecturer called
  it an open question. Now, in both prompts, the board decides only how names and
  formulas are written. If speech and board disagree about whether a relation
  holds or its direction, the rest of the lecture decides, and a formula's status
  comes from what the lecturer says. The check also looks for the lecturer's
  support for every statement presented as known. The board-reading prompt
  (`BOARD_SYSTEM_PROMPT`) must keep question marks and negation strokes, or write
  [unclear] next to the relation.
- **Result of 3 real runs with that wording** (Dec 25, 2026): 2 of 3 summaries
  still listed an open question as known, and the check returned 0 corrections
  every time. The two wrong summaries used 0 reasoning tokens (effort `low`). More
  rules were not enough, so the summary now gets effort `medium`, and the check
  must compare claim by claim before it corrects. The summary prompt also asks to
  find where the lecturer says in speech that a relation is known, and to judge
  parallel relations separately.
- **Check** (`buildSummaryCheckMessages`, feature `summary_check`): a second call
  gets the transcript and the summary with numbered lines. It returns first
  `claims` (at most 20): every relation the summary gives a status to, with its
  status in the summary, its status in the lecture (or `unsupported`) and a spoken
  quote of at most 15 words; [Board] text is not evidence. Then `corrections`:
  only the lines to correct (an empty text removes a line). The server applies
  the corrections; all other lines stay exactly as written.
- **Claims are only counted:** `summary_checked` logs the numbers `corrections`,
  `claims` and `unresolved` (presented as known or proven, but open, assumed or
  unsupported in the lecture, and the line was not corrected), never their text.
  Missing or malformed claims are ignored, and the two numbers are left out.
- **Failed check:** a provider error, a timeout, too little time, an invalid reply
  or a result with no text logs `summary_check_failed` with the cause and returns
  the original summary. One invalid correction discards the whole reply.
- **Quota:** one AI action for both calls; the cost of both is recorded on the day
  the action was charged to.
- **Settings:** effort `medium` for the summary (`SUMMARY_REASONING_EFFORT`; was a
  fixed `low` with 6000 output tokens) and for its check
  (`SUMMARY_CHECK_REASONING_EFFORT`), 8000 output tokens each, at most 20
  corrections (`MAX_SUMMARY_CORRECTIONS` in `prompts.ts`). Both
  calls share 65 s (the first gets at most `OPENAI_TIMEOUT_MS`, 60 s); the check
  needs at least 10 s left. The extension aborts after 75 s.

**Open:**

- [ ] Real-key run on the synthetic PF / PC transcript and on a real lecture: are
      errors corrected, and are correct lines left alone? Repeat the 3 runs on
      the lecture with the bare [Board] formula now that the check lists claims:
      is the open question still called known, and is `unresolved` 0?
- [ ] Response time (one summary took 5.7–7.7 s at effort `low`, before the check)
      and cost. A slow first call leaves less of the shared 65 s; under 10 s the
      check is skipped (`summary_check_failed`, cause `no_time_left`).
- [ ] Whether `medium` effort fits in 8000 output tokens on a long lecture
      (otherwise `summary_check_failed` is logged and the summary is unchecked).

## Things the owner does (outside the code)

- OpenAI: a dedicated project for the server, its own API key, a budget alert.
  The key goes only into `server/.env` locally and Render's environment
  settings — never into chat, code or commits.
- Render account connected to GitHub.
- Google Cloud project + OAuth consent screen + Web OAuth client (done for
  step 3). Add every account that tests sign-in as a test user in Google
  Auth Platform while the app is in Testing mode. Move the app to production
  (verification of the consent screen) in step 5.
- Server address: decided Dec 12, 2026 to keep the Render URL (no custom
  domain). It is a host permission in `manifest.json`, so changing it later
  makes Chrome ask users for permission again.

## Related

- `server/README.md`: running the server, API reference, error kinds.
- Board capture (phase A server code done, see "2.1.0 board capture — Phase A"; phase B2 extension code done, see "Phase B2"): frames from the existing tabCapture
  stream, change detection, ≤ 1 frame/minute, sent via the server to
  `gpt-6-luna` (accepts images), appended to the transcript as
  `[Board 12:30] ...`; counts toward the quota; must be disclosed in the
  privacy policy.
