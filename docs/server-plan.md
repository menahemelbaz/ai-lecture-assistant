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
| **Jan 1, 2027** | Checkpoint: the server-based extension version must be submitted to the Chrome Web Store. If not, ship a client-only release that only swaps the models (names are hard-coded in `src/background/askLectureClient.ts`, `quizClient.ts`, `summaryClient.ts`, `src/offscreen/streamUploader.ts`). |
| **Jan 14, 2027** | OpenAI shuts down `gpt-4o-mini-2024-07-18` (used by the published 1.1.0). Replacement: `gpt-6-luna`. |
| **Feb 26, 2027** | OpenAI shuts down `whisper-1` and `gpt-4o-mini-transcribe`. Replacement: `gpt-transcribe` / `gpt-live-transcribe`. |

## Decisions

1. **Billing:** the owner pays OpenAI. Free daily quota for everyone; a monthly
   subscription for more (payments come after launch).
2. **Auth:** Google sign-in only.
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

## Cost model (estimates, to be measured)

Assumption: one hour of Hebrew lecture ≈ 50K characters ≈ 20K tokens.

| Per lecture hour | Approx. cost |
|---|---|
| Transcription, 60 min | $0.27 |
| 10 chat questions (full transcript sent each time) | $0.025 |
| Summary | $0.004 |
| Quiz set (topics + 5 questions) | $0.015 |
| **Total** | **≈ $0.31** (~85% transcription) |

A free user at the full daily quota: ≈ $3.2/month if used 10 days, ≈ $9.5 if
used every day. The $50 ceiling covers roughly 15 active free users.

## Abuse protection (cost control)

Implemented in step 1 (`server/src/config.ts`, `server/src/app.ts`):
JSON and audio bodies ≤ 1 MB; transcript ≤ 200,000 characters (~4 hours,
calibrate with real data); limits on every other field; unknown fields
rejected; model, prompt, reasoning effort and output-token limit fixed per
endpoint; audio duration measured on the server; audio chunks ≤ 30 s.

To add: per-user daily quotas, the monthly free-tier ceiling (step 2), request
rate limiting per user/IP (step 2 or 5).

## Step plan

| # | Step | Status |
|---|---|---|
| 1 | Server skeleton: endpoints, prompts, new models, limits, tests | ✅ done (Dec 2) — not yet run against the real OpenAI API |
| 1b | Smoke test with a real key (`server/scripts/smoke.mjs`, checklist in `server/README.md`) | **in progress** |
| 2 | Postgres + users + daily usage counters + quota checks + $50 ceiling + `render.yaml`; deploy to Render | todo |
| 3 | Google sign-in: `identity` permission + OAuth client (Chrome extension type), server verifies Google tokens, replaces `DEV_AUTH_TOKEN` | todo |
| 4 | Switch the extension to the server: new API client, remove the API key and options page key field, host permission for the server domain instead of `api.openai.com`, error messages for quota / too_large / service_busy | todo |
| 5 | Privacy policy + store disclosures, version bump, store submission (by Jan 1) | todo |
| later | Payments (check which providers support an Israel-based merchant), paid-tier fair-use cap (~30 h/month proposed) and price, longer audio chunks / Opus, ivrit.ai test, board capture | — |

### Step 1b checklist (first real run)

- [x] `gpt-6-luna` accepts `reasoning_effort` + `max_completion_tokens` on Chat
      Completions (no 400). If not, adjust `server/src/openai.ts`.
- [x] `gpt-transcribe` returns Hebrew text for a 5 s chunk.
- [x] `ai_usage` log lines: tokens per hour of Hebrew transcript (calibrate
      `MAX_TRANSCRIPT_CHARS` and the cost model); `cachedPromptTokens` > 0 on
      repeated questions.
- [ ] OpenAI usage dashboard: is a 5 s chunk billed as 5 s or rounded up? If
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
  - Still pending: the 5 s billing check in the OpenAI usage dashboard (owner).

### Step 2 design notes

- Tables: `users` (id, google_sub unique, email, created_at, plan),
  `daily_usage` (user_id, day in Israel time, audio_seconds, ai_actions,
  est_cost_usd), `monthly_spend` (month, free_tier_cost_usd).
- Check quota before calling OpenAI; record usage after a successful call.
  Make the check-and-increment atomic (single SQL statement / transaction) so
  parallel requests can't overshoot.
- Quiz set = one action: charge the action on `/v1/quiz/topics`, then allow up
  to 5 `/v1/quiz/question` calls for that set without charging (e.g. return a
  short-lived set id from topics and require it on questions).
- Estimated cost per request from the logged usage: audio seconds × price, and
  tokens × price (cached input at the cached rate). Prices in config.
- Until step 3, the dev token maps to one test user.
- New error kinds for the extension: `quota_exceeded` (with reset time) and
  `free_tier_paused`.

## Things the owner does (outside the code)

- OpenAI: a dedicated project for the server, its own API key, a budget alert.
  The key goes only into `server/.env` locally and Render's environment
  settings — never into chat, code or commits.
- Render account connected to GitHub.
- Google Cloud project + OAuth consent screen (before step 3).
- A domain for the server before store submission: the server URL becomes a
  host permission in `manifest.json`, and changing it later makes Chrome ask
  users for permission again.

## Related

- `server/README.md`: running the server, API reference, error kinds.
- Board capture (planned after launch): frames from the existing tabCapture
  stream, change detection, ≤ 1 frame/minute, sent via the server to
  `gpt-6-luna` (accepts images), appended to the transcript as
  `[Board 12:30] ...`; counts toward the quota; must be disclosed in the
  privacy policy.
