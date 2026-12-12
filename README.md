<p align="center">
  <img src="images/logo.png" alt="AI Lecture Assistant Logo" width="180">
</p>

# AI Lecture Assistant

AI Lecture Assistant is a Chrome extension designed to help students study recorded lectures more efficiently.

It captures lecture audio while the user watches a recorded video, builds a transcript, and uses the lecture content to support review and practice.

The extension provides tools for generating printable lecture summaries, asking questions based on the active transcript, and practicing lecture topics with immediate feedback.

Users sign in with Google. The AI features run through the project's own server (`server/`), so no OpenAI API key is needed.

## Features

* Printable lecture summary generation
* AI chat based on the active lecture transcript
* Topic-based practice questions with feedback and explanations

## Configuration

The settings page opens on first install. To use the extension, the user signs in with Google and accepts the privacy terms. The page also shows today's usage: transcription minutes, AI actions, and when they reset.

## Screenshots

### Main Extension Button

The extension adds a floating button to the lecture page, allowing the user to access the study tools while watching the lecture.

<img src="assets/main-button.png" alt="Main Extension Button" width="350">

### Study Tools Menu

The extension provides quick access to lecture summaries, lecture-based AI chat, and practice questions.

<img src="assets/feature-buttons.png" alt="Study Tools Menu" width="300">

### Summary Generation

The extension generates a formatted lecture summary that can be printed or saved as a PDF.

<img src="assets/summary-process.png" alt="Summary Generation" width="380">

### Lecture-Based AI Chat

The chat interface allows students to ask questions based on the accumulated transcript of the active lecture.

<img src="assets/chat-panel.png" alt="Lecture-Based AI Chat" width="380">

### Practice Questions

The practice interface generates questions from lecture topics and provides immediate feedback with explanations.

<img src="assets/practice-questions.png" alt="Lecture Practice Questions" width="700">

## Tech Stack

* TypeScript
* Chrome `tabCapture`
* Offscreen Documents
* Web Audio API
* Node.js, Fastify and PostgreSQL server that calls the OpenAI API (see `server/README.md`)

## Architecture

The extension provides the user interface, coordinates tab-audio capture, and manages lecture sessions. The transcript is stored locally in the browser.

The offscreen document records audio in chunks of up to 30 seconds and sends them to the server for transcription. Chat answers, summaries, and practice questions are requested from the server together with the transcript. The server calls OpenAI, enforces daily quotas, and does not store audio or transcripts.

The codebase is organized into modular components for content scripts, background logic, offscreen audio processing, transcript storage, and AI-powered learning features.

## Testing sign-in locally (development)

The server-based version is not in the Chrome Web Store yet (see
`docs/server-plan.md`). Test it with the unpacked extension:

1. Build: `npm run build` at the repo root.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the repository folder (the one with
   `manifest.json`).
3. Because `manifest.json` contains the store item's `"key"`, the unpacked
   build has the **same ID** as the Chrome Web Store version
   (`cjjakhigegkmijjjjjiidgfgdnkaigei`); that is what makes Google's redirect
   URI match. Remove or disable the store version in that Chrome profile
   first, or use a separate Chrome profile.
4. Open the extension's options page and click **Sign in with Google**.
   While the Google app is in Testing mode, the account must be listed as a
   test user in Google Auth Platform; other accounts are refused by Google.
