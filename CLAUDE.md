# AI Lecture Assistant

## Project overview

This repository contains a Chrome extension (mainly under `src/`) and its
backend (`server/`).

Users sign in with Google. Every AI request goes from the extension to the
server, which calls OpenAI with the owner's key and enforces daily quotas. The
extension holds no OpenAI key, prompts or model names.

The version in the Chrome Web Store (1.1.0) still calls OpenAI directly with
the user's own key. The server-based version is released in step 5 of
`docs/server-plan.md`.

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
- `src/background/` — background-related modules, including the feature
  clients (ask, quiz, summary), user-facing error wording (`errorMessages.ts`),
  transcript storage, and recording control
- `src/config/` — `serverClient.ts` is the REST client for the server, used by
  the background and the offscreen document; `server.ts` holds the server URL
  and the Google OAuth client ID
- `src/background/serverAuth.ts` — Google sign-in (launchWebAuthFlow) and the
  stored server session
- `src/content/` — scripts injected into web pages
- `offscreen.html` — offscreen document HTML entry point
- `src/offscreen.ts` — offscreen document TypeScript entry point
- `src/offscreen/` — offscreen-related modules, including audio capture,
  transcription uploads, and the summary request
- `src/options/` — extension settings interface (Google account, daily usage,
  privacy consent)
- `src/types.ts` — shared TypeScript types
- `scripts/copy-assets.mjs` — copies static assets (.html, .css) into `dist/`
- `style/` — stylesheets
- `assets/` and `images/` — static assets
- `dist/` — generated build output; never edit directly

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
- Audio capture requires the user's consent (`privacyConsentServerV1`).

## Security rules

- Never commit API keys, tokens, passwords or user data.
- Do not add browser permissions without explaining why.
- Never expose the session token to content scripts or page context.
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