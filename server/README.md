# AI Lecture Assistant — Server

Backend for the extension. It receives transcription, chat, summary and quiz
requests from the extension, calls OpenAI with the server's own key, and returns
the results. Prompts and model choice live here, so the extension can only ask
for a feature, never send its own prompt or pick a model.

**Status:** step 1 of the migration (MVP skeleton). Not used by the extension
yet. Authentication is a temporary shared token (`DEV_AUTH_TOKEN`); Google
sign-in, the database, usage quotas and payments come in the next steps.

## What the server stores

Nothing yet. Audio and transcripts are processed per request and never written
to disk or logs. Logs contain the request method, URL, status, and per-call
usage numbers (audio seconds, token counts), never request bodies or headers.

## Run locally

Requires Node.js 22+.

```bash
cd server
npm install
cp .env.example .env       # then fill in OPENAI_API_KEY and DEV_AUTH_TOKEN
npm run dev                # builds and starts on http://localhost:3000
npm test                   # unit tests (no OpenAI calls)
```

Generate a dev token:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### First run against OpenAI (smoke test)

With the server running in one terminal:

```bash
# A 5-second test chunk from any recording:
ffmpeg -i lecture.mp3 -ss 60 -t 5 -ac 1 -ar 16000 -c:a pcm_s16le chunk.wav

node --env-file=.env scripts/smoke.mjs chunk.wav            # transcript = the chunk's text
node --env-file=.env scripts/smoke.mjs chunk.wav lecture.txt # with a longer transcript
```

Check on the first real run:

- [ ] `gpt-6-luna` accepts `reasoning_effort` + `max_completion_tokens` on Chat
      Completions (no 400 errors).
- [ ] `gpt-transcribe` returns Hebrew text from a 5-second chunk.
- [ ] Token counts in the `ai_usage` log lines: how many tokens one hour of
      Hebrew transcript is (calibrates `MAX_TRANSCRIPT_CHARS`), and whether
      `cachedPromptTokens` is non-zero on repeated questions.
- [ ] OpenAI usage dashboard: is a 5-second chunk billed as 5 seconds, or
      rounded up? If rounded, switch the extension to longer chunks.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OPENAI_API_KEY` | — (required) | Server's OpenAI key. Use a dedicated project with a monthly spend limit. |
| `DEV_AUTH_TOKEN` | — (required, ≥ 32 chars) | Temporary shared bearer token until Google sign-in. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address (Render sets `PORT`). |
| `CHAT_MODEL` | `gpt-6-luna` | Model for ask, summary and quiz. |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | Speech-to-text model. |
| `MAX_TRANSCRIPT_CHARS` | `200000` | Transcript limit (~4 hours of Hebrew lecture). |
| `MAX_AUDIO_SECONDS` | `30` | Longest accepted audio chunk. |
| `OPENAI_TIMEOUT_MS` | `60000` | Timeout per OpenAI call. |

Reasoning effort and output-token limits per feature are in `src/config.ts`.

## API

All `/v1/*` endpoints except `/v1/config` need `Authorization: Bearer <token>`.
Errors always look like `{ "ok": false, "errorKind": "...", "error": "..." }`.

| Endpoint | Body | Success response |
|---|---|---|
| `GET /health` | — | `{ ok }` |
| `GET /v1/config` | — | `{ ok, limits: { maxTranscriptChars, maxQuestionChars, maxAudioSeconds } }` |
| `POST /v1/transcribe` | raw WAV, `Content-Type: audio/wav` (mono, 16-bit PCM) | `{ ok, text, seconds }` |
| `POST /v1/ask` | `{ question, transcript }` | `{ ok, answer }` |
| `POST /v1/summary` | `{ transcript }` | `{ ok, summary }` (Markdown + LaTeX) |
| `POST /v1/quiz/topics` | `{ transcript }` | `{ ok, enoughContent, topics? }` |
| `POST /v1/quiz/question` | `{ transcript, topic, previousQuestions? }` | `{ ok, enoughContent, question?, options? }` |

| `errorKind` | HTTP | When |
|---|---|---|
| `unauthorized` | 401 | Missing or wrong token |
| `invalid_request` | 400 | Malformed body, missing or unknown fields |
| `too_large` | 413 | Body over 1 MB, a field over its limit, audio chunk too long |
| `unsupported_audio` | 400 | Not mono 16-bit PCM WAV |
| `service_busy` | 503 | OpenAI rate-limited the server's account |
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

## Layout

```
src/
  index.ts        entry point (config + OpenAI providers + listen)
  app.ts          Fastify app, error handling, route registration
  config.ts       environment variables and all limits
  auth.ts         temporary bearer-token check (Google sign-in replaces it)
  ai.ts           provider interfaces (chat, transcription)
  openai.ts       OpenAI implementation of the providers
  prompts.ts      prompts for every feature (moved from the extension)
  wav.ts          WAV header parsing / duration
  errors.ts       error response helpers
  routes/         transcribe + chat features (ask, summary, quiz)
test/             unit tests with fake providers (node:test)
scripts/smoke.mjs manual end-to-end check with a real key
```
