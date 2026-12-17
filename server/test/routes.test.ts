import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { AUTH, devUserId, makeApp, makeFakeAi, makeWav, TEST_ENV, textOf } from "./helpers.js";

async function newQuizSet(store: MemoryUsageStore): Promise<string> {
    const now = new Date();
    return store.createQuizSet(await devUserId(store), now, new Date(0));
}

const VALID_QUESTION = {
    question: "מהי נגזרת?",
    options: [
        { text: "א", isCorrect: false, explanation: "לא" },
        { text: "ב", isCorrect: true, explanation: "כן" },
        { text: "ג", isCorrect: false, explanation: "לא" },
        { text: "ד", isCorrect: false, explanation: "לא" },
    ],
};

const LECTURE = "היום נדבר על נגזרות ועל הקשר שלהן לשיפוע של פונקציה.";

test("health and config are public", async () => {
    const app = makeApp(makeFakeAi());

    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 200);

    const config = await app.inject({ method: "GET", url: "/v1/config" });
    assert.equal(config.statusCode, 200);
    assert.equal(config.json().limits.maxTranscriptChars, 200000);
});

test("feature endpoints require the bearer token", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const missing = await app.inject({
        method: "POST",
        url: "/v1/ask",
        payload: { question: "q", transcript: "" },
    });
    assert.equal(missing.statusCode, 401);
    assert.equal(missing.json().errorKind, "unauthorized");

    const wrong = await app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: { authorization: "Bearer nope" },
        payload: { question: "q", transcript: "" },
    });
    assert.equal(wrong.statusCode, 401);

    assert.equal(ai.chatCalls.length, 0);
});

test("ask returns the model answer with server-chosen settings", async () => {
    const ai = makeFakeAi({ chatText: "תשובה" });
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: AUTH,
        payload: { question: "מה זה שיפוע?", transcript: LECTURE },
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, answer: "תשובה" });
    assert.equal(ai.chatCalls[0].reasoningEffort, "low");
    assert.match(textOf(ai.chatCalls[0].messages[1]), /<<<TRANSCRIPT>>>/);
});

test("a transcript over the limit is rejected before calling OpenAI", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai, { MAX_TRANSCRIPT_CHARS: "100" });

    const res = await app.inject({
        method: "POST",
        url: "/v1/summary",
        headers: AUTH,
        payload: { transcript: "א".repeat(101) },
    });

    assert.equal(res.statusCode, 413);
    assert.equal(res.json().errorKind, "too_large");
    assert.equal(ai.chatCalls.length, 0);
});

test("a body over 1 MB is rejected", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/summary",
        headers: AUTH,
        payload: { transcript: "a".repeat(1024 * 1024 + 10) },
    });

    assert.equal(res.statusCode, 413);
    assert.equal(ai.chatCalls.length, 0);
});

test("unknown fields are rejected (no custom prompts or models)", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: AUTH,
        payload: { question: "q", transcript: "", model: "gpt-6-sol" },
    });

    assert.equal(res.statusCode, 400);
    assert.equal(ai.chatCalls.length, 0);
});

test("summary returns Markdown text", async () => {
    const app = makeApp(makeFakeAi({ chatText: "# סיכום" }));

    const res = await app.inject({
        method: "POST",
        url: "/v1/summary",
        headers: AUTH,
        payload: { transcript: LECTURE },
    });

    assert.deepEqual(res.json(), { ok: true, summary: "# סיכום" });
});

test("quiz topics: too little transcript skips the model", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/quiz/topics",
        headers: AUTH,
        payload: { transcript: "שלום" },
    });

    assert.deepEqual(res.json(), { ok: true, enoughContent: false });
    assert.equal(ai.chatCalls.length, 0);
});

test("quiz topics are parsed and capped at four", async () => {
    const ai = makeFakeAi({
        chatText: JSON.stringify({ topics: ["א", "ב", "ג", "ד", "ה"] }),
    });
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/quiz/topics",
        headers: AUTH,
        payload: { transcript: LECTURE },
    });

    const { quizSetId, ...rest } = res.json();
    assert.deepEqual(rest, {
        ok: true,
        enoughContent: true,
        topics: ["א", "ב", "ג", "ד"],
    });
    assert.equal(typeof quizSetId, "string");
    assert.equal(ai.chatCalls[0].json, true);
});

test("quiz question puts the transcript before the changing parts", async () => {
    const ai = makeFakeAi({ chatText: JSON.stringify(VALID_QUESTION) });
    const store = new MemoryUsageStore();
    const app = makeApp(ai, {}, { store });

    const res = await app.inject({
        method: "POST",
        url: "/v1/quiz/question",
        headers: AUTH,
        payload: {
            quizSetId: await newQuizSet(store),
            transcript: LECTURE,
            topic: "נגזרות",
            previousQuestions: ["שאלה קודמת"],
        },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.json().options.length, 4);

    const prompt = textOf(ai.chatCalls[0].messages[1]);
    assert.ok(prompt.startsWith("Lecture transcript:"));
    assert.ok(prompt.indexOf(LECTURE) < prompt.indexOf("Topic to quiz on"));
    assert.ok(prompt.includes("- שאלה קודמת"));
});

test("quiz question with two correct options is rejected", async () => {
    const broken = structuredClone(VALID_QUESTION);
    broken.options[0].isCorrect = true;

    const store = new MemoryUsageStore();
    const app = makeApp(makeFakeAi({ chatText: JSON.stringify(broken) }), {}, { store });

    const res = await app.inject({
        method: "POST",
        url: "/v1/quiz/question",
        headers: AUTH,
        payload: { quizSetId: await newQuizSet(store), transcript: LECTURE, topic: "נגזרות" },
    });

    assert.equal(res.statusCode, 502);
    assert.equal(res.json().errorKind, "upstream_failed");
});

test("too many previous questions are rejected", async () => {
    const app = makeApp(makeFakeAi());

    const res = await app.inject({
        method: "POST",
        url: "/v1/quiz/question",
        headers: AUTH,
        payload: {
            quizSetId: "00000000-0000-4000-8000-000000000000",
            transcript: LECTURE,
            topic: "נגזרות",
            previousQuestions: Array.from({ length: 21 }, (_, i) => `q${i}`),
        },
    });

    assert.equal(res.statusCode, 413);
});

test("OpenAI rate limiting maps to 503 service_busy", async () => {
    const app = makeApp(
        makeFakeAi({
            chatResult: { ok: false, errorKind: "rate_limited", error: "429 detail" },
        })
    );

    const res = await app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: AUTH,
        payload: { question: "q", transcript: "" },
    });

    assert.equal(res.statusCode, 503);
    assert.equal(res.json().errorKind, "service_busy");
    // OpenAI's own error text never reaches the client.
    assert.ok(!res.body.includes("429 detail"));
});

test("transcribe returns text and the server-measured duration", async () => {
    const ai = makeFakeAi({ transcriptText: "שלום לכולם" });
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...AUTH, "content-type": "audio/wav" },
        payload: makeWav(5),
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, text: "שלום לכולם", seconds: 5 });
    assert.equal(ai.transcribeCalls.length, 1);
});

test("transcribe rejects chunks longer than the limit", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai, { MAX_AUDIO_SECONDS: "10" });

    const res = await app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...AUTH, "content-type": "audio/wav" },
        payload: makeWav(11),
    });

    assert.equal(res.statusCode, 413);
    assert.equal(ai.transcribeCalls.length, 0);
});

test("transcribe rejects audio that is not a supported WAV", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...AUTH, "content-type": "audio/wav" },
        payload: Buffer.from("not audio at all, just some bytes".repeat(3)),
    });

    assert.equal(res.statusCode, 400);
    assert.equal(res.json().errorKind, "unsupported_audio");
    assert.equal(ai.transcribeCalls.length, 0);
});

test("transcribe rejects bodies over 1 MB", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai);

    const res = await app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...AUTH, "content-type": "audio/wav" },
        payload: makeWav(40),
    });

    assert.equal(res.statusCode, 413);
    assert.equal(ai.transcribeCalls.length, 0);
});

test("config refuses a short dev token", async () => {
    const { loadConfig } = await import("../src/config.js");

    assert.throws(() =>
        loadConfig({ ...TEST_ENV, DEV_AUTH_TOKEN: "short" })
    );
});

test("config requires DATABASE_URL", async () => {
    const { loadConfig } = await import("../src/config.js");
    const { DATABASE_URL: _omit, ...rest } = TEST_ENV;

    assert.throws(() => loadConfig(rest), /DATABASE_URL/);
});

test("prompt_cache_key is a hash per user and feature, and can be disabled", async () => {
    const ai = makeFakeAi();
    const store = new MemoryUsageStore();
    const app = makeApp(ai, {}, { store });
    const payload = { question: "q", transcript: LECTURE };

    await app.inject({ method: "POST", url: "/v1/ask", headers: AUTH, payload });
    await app.inject({ method: "POST", url: "/v1/ask", headers: AUTH, payload });
    await app.inject({ method: "POST", url: "/v1/summary", headers: AUTH, payload: { transcript: LECTURE } });

    const [askKey1, askKey2, summaryKey] = ai.chatCalls.map((c) => c.cacheKey);
    assert.match(askKey1 ?? "", /^[0-9a-f]{32}$/);
    assert.equal(askKey1, askKey2);
    assert.notEqual(askKey1, summaryKey);
    assert.ok(!askKey1?.includes(await devUserId(store)));

    const off = makeFakeAi();
    const offApp = makeApp(off, { PROMPT_CACHE_KEY_ENABLED: "false" });
    await offApp.inject({ method: "POST", url: "/v1/ask", headers: AUTH, payload });
    assert.equal(off.chatCalls[0].cacheKey, undefined);
});
