// Manual end-to-end check against a running server with a real OpenAI key.
// Calls every endpoint and prints the result and timing, so the first real run
// shows whether OpenAI accepts the request parameters. All 5 quiz questions of
// one set are asked, on its first topic, and printed in full; today's usage is
// printed at the end (each run uses 3 AI actions and the chunk's audio seconds).
//
// Usage (server running in another terminal with `npm run dev`):
//   node --env-file=.env scripts/smoke.mjs <chunk.wav> [transcript.txt]
//
// Auth: SMOKE_TOKEN (a session token from a real sign-in) if set, otherwise
// DEV_AUTH_TOKEN (only works while the server has dev auth enabled).
//
// Make a test chunk from any recording (ffmpeg):
//   ffmpeg -i lecture.mp3 -ss 60 -t 5 -ac 1 -ar 16000 -c:a pcm_s16le chunk.wav

import { readFile } from "node:fs/promises";

const BASE_URL = process.env.SMOKE_URL || `http://localhost:${process.env.PORT || 3000}`;
const TOKEN = process.env.SMOKE_TOKEN || process.env.DEV_AUTH_TOKEN;

const [wavPath, transcriptPath] = process.argv.slice(2);

if (!TOKEN || !wavPath) {
  console.error("Usage: node --env-file=.env scripts/smoke.mjs <chunk.wav> [transcript.txt]");
  process.exit(1);
}

const auth = { authorization: `Bearer ${TOKEN}` };

/** Prints the start of the JSON body, or what `print` makes of a success. */
async function call(name, path, init, print) {
  const started = Date.now();
  const res = await fetch(BASE_URL + path, init);
  const body = await res.json().catch(() => ({}));
  const ms = Date.now() - started;

  console.log(`\n=== ${name}: HTTP ${res.status} in ${ms} ms`);
  if (print && res.ok) {
    print(body);
  } else {
    console.log(JSON.stringify(body, null, 2).slice(0, 1500));
  }

  return body;
}

function postJson(path, payload) {
  return {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function printQuizQuestion(body) {
  if (!body.enoughContent) {
    console.log("(not enough content)");
    return;
  }

  console.log(body.question);
  body.options.forEach((option, index) => {
    console.log(`\n${option.isCorrect ? "[X]" : "[ ]"} ${index + 1}. ${option.text}`);
    console.log(`      ${option.explanation}`);
  });
}

const wav = await readFile(wavPath);
const transcribed = await call("transcribe", "/v1/transcribe", {
  method: "POST",
  headers: { ...auth, "content-type": "audio/wav" },
  body: wav,
});

/**
 * Use a longer transcript file when given (better test of cost and caching),
 * otherwise the text from the audio chunk.
 */
const transcript = transcriptPath
  ? (await readFile(transcriptPath, "utf8")).trim()
  : transcribed.text || "";

console.log(`\n(transcript used below: ${transcript.length} characters)`);

await call(
  "ask",
  "/v1/ask",
  postJson("/v1/ask", {
    question: "מה הנושא המרכזי של ההרצאה?",
    transcript,
  }),
);

await call("summary", "/v1/summary", postJson("/v1/summary", { transcript }));

const topics = await call(
  "quiz topics",
  "/v1/quiz/topics",
  postJson("/v1/quiz/topics", { transcript }),
);

if (topics.enoughContent && topics.quizSetId && topics.topics?.length) {
  // A whole set on one topic, like the extension: each request names the
  // earlier questions, so every question angle is used once.
  const topic = topics.topics[0];
  const previousQuestions = [];
  console.log(`\n(quiz topic: ${topic}; [X] marks the correct option)`);

  for (let number = 1; number <= 5; number++) {
    const result = await call(
      `quiz question ${number}/5`,
      "/v1/quiz/question",
      postJson("/v1/quiz/question", {
        quizSetId: topics.quizSetId,
        transcript,
        topic,
        previousQuestions,
      }),
      printQuizQuestion,
    );

    if (result.question) {
      previousQuestions.push(result.question);
    }
  }
}

await call("usage", "/v1/usage", { headers: auth });

console.log('\nToken usage per call is in the server log (lines with msg "ai_usage").');
