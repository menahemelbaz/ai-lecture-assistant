# AI Lecture Assistant

## Project overview

This repository contains a Chrome extension (Manifest V3, mainly under `src/`)
and its backend (`server/`, deployed on Render at
`https://lecture-assistant-server.onrender.com`).

Users sign in with Google. Every AI request (transcription, chat, summary,
quiz) goes from the extension to the server, which calls OpenAI with the
owner's key and enforces rate limits, daily quotas and a monthly free-tier
ceiling. The extension holds no OpenAI key, prompts or model names.

- `docs/server-plan.md` — the plan: decisions, quotas, deadlines and step
  status. It and the code are the source of truth.
- `server/README.md` — server setup, configuration and API reference.
- `PRIVACY.md` — the privacy policy; keep it true to the code.
- `render.yaml` — Render Blueprint (web service + Postgres, Frankfurt).

The server-based version has been in the Chrome Web Store since 2.0.0. Only
the old 1.x versions called OpenAI directly with the user's own key.

The extension's UI is in Hebrew only. Code, comments and docs are in English;
`PRIVACY.md` has a Hebrew and an English version, which must say the same.

## Working with the owner

- Talk to the owner in Hebrew. Code, comments and docs stay in English.
- Do not run `git commit`, `git push`, or any command that changes git history
  or branches. The owner does all git operations himself. Explain each
  terminal command you suggest in a sentence.
- Never read, print, copy or search `.env` files (including `server/.env`) or
  any file holding keys or tokens. The server loads `.env` itself
  (`node --env-file=.env`); there is no reason to open it. If a value from it
  is needed, ask the owner to check it.
- Before work on the server or on the extension's AI clients, read
  `docs/server-plan.md` (decisions, quotas, deadlines, step plan). When a
  decision changes or a step is finished, update that file.

## Server (`server/`)

- Node.js 22 + TypeScript + Fastify; its own `package.json`, `tsconfig.json`
  and `node_modules`, independent of the extension build. See `server/README.md`.
- The server exposes feature endpoints (transcribe, ask, summary, quiz topics,
  quiz question) plus sign-in, usage and account deletion, never a generic
  OpenAI proxy. Prompts (`server/src/prompts.ts`)
  and model names live on the server; clients must not be able to choose them.
- The migration plan, decisions and step status are in `docs/server-plan.md`.
- All cost and rate limits live in `server/src/config.ts`. Every new endpoint
  or field needs a size limit, checked before any OpenAI call. Secured routes
  are rate-limited per user, public ones per IP (`server/src/rateLimit.ts`).
- Never log request bodies, transcripts, audio or auth headers.
- The server stores no audio or transcripts.
- Postgres via `pg` (no ORM); `DATABASE_URL` is required. Schema changes are
  new files in `server/migrations/NNN_name.sql` (applied at startup, never edit
  an applied one). The database holds users, sessions (token hashes only),
  usage counters, estimated costs and quiz-set ids only: never transcripts,
  audio, questions, answers or prompts. A change to what is stored or logged
  must also update `PRIVACY.md`.
- `DEV_AUTH_TOKEN` is optional and for local smoke tests only; it is not set
  on Render.
- Run `npm test` in `server/` after server changes.

## Browser extension structure

- `manifest.json` — extension configuration, permissions and entry points
- `src/background.ts` — background service worker entry point
- `src/background/` — background-related modules, including the feature
  clients (ask, quiz, summary), user-facing error wording (`errorMessages.ts`),
  transcript storage, and recording control
- `src/config/` — `serverClient.ts` is the REST client for the server, used by
  the background and the offscreen document; `server.ts` holds the server URL
  and the Google OAuth client ID; `privacy.ts` holds the privacy consent key;
  `board.ts` decides whether board capture is on (consent plus the user's
  "Read slides and board" switch, `boardCaptureEnabled`, missing = on)
- `src/background/serverAuth.ts` — Google sign-in (launchWebAuthFlow) and the
  stored server session
- `src/content/` — scripts injected into web pages
- `offscreen.html` — offscreen document HTML entry point
- `src/offscreen.ts` — offscreen document TypeScript entry point
- `src/offscreen/` — offscreen-related modules, including audio capture,
  transcription uploads, the summary request, silence detection and board
  capture (`boardWatcher.ts` decides which frames to send,
  `boardUploader.ts` sends them); `src/content/boardState.ts` reports the
  recorded video's position for it
- `src/options/` — extension settings interface (Google account, daily usage,
  privacy consent)
- `src/types.ts` — shared TypeScript types
- `style/` — stylesheets for the in-page panels
- `vendor/katex/` — bundled KaTeX (math rendering), loaded locally
- `assets/` — store screenshots; `images/` — extension icons and logo
- `dist/` — generated build output (`npm run build`: `tsc`, then the options
  page HTML/CSS are copied); never edit directly

## API and data handling

- All AI requests go to the server through `src/config/serverClient.ts`; the
  extension never calls OpenAI.
- The session token is stored by `src/background/serverAuth.ts`. The offscreen
  document has no `chrome.storage`, so it requests the token from the background
  (`GET_SESSION_TOKEN`, accepted only from the offscreen document).
- The session token is never sent to content scripts, the options page or a web
  page, and is never logged.
- Never retry ask, summary or quiz requests automatically: each may cost the
  user an AI action. Only transcription uploads are retried.
- A fetch in the service worker must get its response within 30 s, or Chrome
  stops the worker. Slower requests run in the offscreen document.
- The service worker is often stopped between audio chunks. Message handlers
  wait for `stateReady`; state that must survive goes in `chrome.storage`.
- Audio chunks and transcripts carry their lecture session id. Text from a
  session that is no longer active must be rejected.
- Audio and board capture require the user's consent (`privacyConsentServerV2`,
  key in `src/config/privacy.ts`).

## Security rules

- Never commit API keys, tokens, passwords or user data. The extension has no
  OpenAI key; do not add one or call OpenAI from it.
- Do not add browser permissions without explaining why.
- Never expose the session token to content scripts, the options page or page
  context, and never log it.
- Treat the transcript and generated summaries as private user data.

## Development rules

- Edit source files, not `dist/`.
- Reuse shared types when possible.
- Do not add dependencies without explaining the need.
- Preserve Manifest V3 compatibility.
- Run TypeScript checking and the production build after changes.
- When changing communication between the extension contexts (content,
  background, offscreen), inspect every side of the flow.

## Code style

- Prettier (root `.prettierrc.json`, `.prettierignore`) is the source of truth
  for formatting, in both the extension and the server. Run `npm run format`
  in the repository root before finishing a change; `npm run format:check`
  must pass.
- Comments on declarations (functions, classes, interfaces, types, module-level
  constants and variables, interface/class/type members) are JSDoc `/** */`.
  Comments inside function bodies, end-of-line comments, file headers and
  section separators use `//`.
- Code and comments are in English.

## Before making changes

1. Read `manifest.json`.
2. Read the root `package.json`.
3. Inspect the relevant `src` directories.
4. Explain the current execution and data flow.
5. List the files that need to change.
6. Identify possible side effects.
7. Wait for approval before implementing broad architectural changes.