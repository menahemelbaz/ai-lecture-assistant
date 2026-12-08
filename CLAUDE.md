# AI Lecture Assistant

## Project overview

This repository contains a Chrome extension and, under `server/`, the backend
it is migrating to.

The browser extension is located mainly under `src/`. In the released version,
all AI features call the OpenAI API directly using the user's personal API key,
which is stored in Chrome extension storage.

Migration in progress: the server in `server/` will proxy every AI request with
the owner's OpenAI key, users will sign in with Google, and the API-key option
will be removed from the extension. Until the extension is switched over, the
rules below about the user's API key still apply to `src/`.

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
  quiz question), never a generic OpenAI proxy. Prompts (`server/src/prompts.ts`)
  and model names live on the server; clients must not be able to choose them.
- The migration plan, decisions and step status are in `docs/server-plan.md`.
- All cost limits live in `server/src/config.ts`. Every new endpoint or field
  needs a size limit, checked before any OpenAI call.
- Never log request bodies, transcripts, audio or auth headers.
- The server stores no audio or transcripts.
- Postgres via `pg` (no ORM); `DATABASE_URL` is required. Schema changes are
  new files in `server/migrations/NNN_name.sql` (applied at startup, never edit
  an applied one). The database holds users, usage counters, estimated costs
  and quiz-set ids only: never transcripts, audio or prompts.
- Run `npm test` in `server/` after server changes.

## Browser extension structure

- `manifest.json` — extension configuration, permissions and entry points
- `src/background.ts` — background service worker entry point
- `src/background/` — background-related modules, including the OpenAI clients
  (chat, ask, quiz, summary), transcript storage, and recording control
- `src/config/` — the OpenAI REST client and API-key access; `server.ts` holds
  the server URL and the Google OAuth client ID
- `src/background/serverAuth.ts` — Google sign-in (launchWebAuthFlow) and the
  server session token (stays in the background)
- `src/content/` — scripts injected into web pages
- `offscreen.html` — offscreen document HTML entry point
- `src/offscreen.ts` — offscreen document TypeScript entry point
- `src/offscreen/` — offscreen-related modules, including audio capture and
  direct Whisper transcription
- `src/options/` — extension settings interface (Google account, API key management)
- `src/types.ts` — shared TypeScript types
- `scripts/copy-assets.mjs` — copies static assets (.html, .css) into `dist/`
- `style/` — stylesheets
- `assets/` and `images/` — static assets
- `dist/` — generated build output; never edit directly

## API and data handling

- AI transcription, chat, quiz, and summary requests go directly from the
  extension to the OpenAI API.
- The user's OpenAI API key is read only through `src/background/apiKeyStore.ts`.
  The offscreen document requests it from the background rather than reading
  storage directly.
- The API key is never exposed to content scripts or to the web page.

## Security rules

- Never commit API keys, tokens, passwords or user data.
- Do not add browser permissions without explaining why.
- Never expose the user's API key to content scripts or page context.
- Treat the transcript and generated summaries as private user data.

## Development rules

- Edit source files, not `dist/`.
- Reuse shared types when possible.
- Do not add dependencies without explaining the need.
- Preserve Manifest V3 compatibility.
- Run TypeScript checking and the production build after changes.
- When changing communication between the extension contexts (content,
  background, offscreen), inspect every side of the flow.

## Before making changes

1. Read `manifest.json`.
2. Read the root `package.json`.
3. Inspect the relevant `src` directories.
4. Explain the current execution and data flow.
5. List the files that need to change.
6. Identify possible side effects.
7. Wait for approval before implementing broad architectural changes.