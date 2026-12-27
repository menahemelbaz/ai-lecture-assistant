<p align="center">
  <img src="images/logo.png" alt="AI Lecture Assistant Logo" width="180">
</p>

# AI Lecture Assistant

AI Lecture Assistant is a Chrome extension designed to help students study recorded lectures more efficiently.

It captures lecture audio while the user watches a recorded video, builds a transcript, reads the slides and board shown in the video, and uses the lecture content to support review and practice.

The extension provides tools for generating printable lecture summaries, asking questions based on the active transcript, and practicing lecture topics with immediate feedback.

Users sign in with Google. The AI features run through the project's own server (`server/`), so no OpenAI API key is needed.

The user interface is in Hebrew. The chat answers in the language of the question; summaries and practice questions follow the language of the lecture.

## Features

* Lecture transcription while the video plays
* Reading slides and the board from the lecture video into the transcript
* Printable lecture summary generation
* AI chat based on the active lecture transcript
* Topic-based practice questions with feedback and explanations

## Configuration

The settings page opens on first install. To use the extension, the user signs in with Google and accepts the privacy terms. The page also shows today's usage: transcription minutes, AI actions, and when they reset.

The "קריאת השקופיות והלוח" (Read slides and board) switch turns reading from the video on or off. It is on by default. The "מחיקת החשבון" (Delete account) button deletes the account.

## Screenshots

### Main Extension Button

The extension adds a floating button, "עוזר ההרצאות" (Lecture assistant), to the lecture page, allowing the user to access the study tools while watching the lecture.

<img src="assets/main-button.png" alt="Main Extension Button" width="350">

### Study Tools Menu

The menu has three buttons:

* "סיכום ההרצאה" (Lecture summary)
* "שאלות על ההרצאה" (Questions about the lecture): the AI chat
* "תרגול נושאי ההרצאה" (Practice lecture topics)

<img src="assets/feature-buttons.png" alt="Study Tools Menu" width="300">

### Summary Generation

The extension generates a formatted lecture summary that can be printed or saved as a PDF with "ייצוא ל-PDF" (Export to PDF).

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

The offscreen document records audio in chunks of up to 30 seconds and sends them to the server for transcription. While "קריאת השקופיות והלוח" (Read slides and board) is on, it also takes pictures of the video area when the slide or board changes and sends them to the server, and the text read from them is added to the transcript.

Chat answers, summaries, and practice questions are requested from the server together with the transcript. The server calls OpenAI, enforces daily quotas, and does not store audio, pictures, or transcripts.

The codebase is organized into modular components for content scripts, background logic, offscreen audio processing, transcript storage, and AI-powered learning features.

## Testing sign-in locally (development)

The server-based version has been in the Chrome Web Store since 2.0.0. To test
local changes, use the unpacked extension:

1. Build: `npm run build` at the repo root.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the repository folder (the one with
   `manifest.json`).
3. Because `manifest.json` contains the store item's `"key"`, the unpacked
   build has the **same ID** as the Chrome Web Store version
   (`cjjakhigegkmijjjjjiidgfgdnkaigei`); that is what makes Google's redirect
   URI match. Remove or disable the store version in that Chrome profile
   first, or use a separate Chrome profile.
4. Open the extension's options page and click
   **התחברות עם Google** (Sign in with Google).
