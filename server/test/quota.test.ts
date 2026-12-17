// Quotas, refunds, quiz sets and the free-tier ceiling, with the in-memory
// store and a fixed clock.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { AUTH, devUserId, makeApp, makeClock, makeFakeAi, makeWav, textOf } from "./helpers.js";

const LECTURE = "היום נדבר על נגזרות ועל הקשר שלהן לשיפוע של פונקציה.";

// 12:00 Israel time (UTC+2): the day resets at 22:00Z, the month on Dec 31 22:00Z.
const NOON = "2026-12-07T10:00:00Z";
const NEXT_MIDNIGHT = "2026-12-07T22:00:00.000Z";
const NEXT_MONTH = "2026-12-31T22:00:00.000Z";

const VALID_QUESTION = {
    question: "מהי נגזרת?",
    options: [
        { text: "א", isCorrect: false, explanation: "לא" },
        { text: "ב", isCorrect: true, explanation: "כן" },
        { text: "ג", isCorrect: false, explanation: "לא" },
        { text: "ד", isCorrect: false, explanation: "לא" },
    ],
};

// Chat fake that answers topics and questions like the real model would.
function quizAi(topics: string[] = ["נגזרות", "שיפוע"]) {
    return makeFakeAi({
        chatText: (request) =>
            textOf(request.messages[0]).includes("extract the main general topics")
                ? JSON.stringify({ topics })
                : JSON.stringify(VALID_QUESTION),
    });
}

function setup(
    ai = makeFakeAi(),
    env: Record<string, string> = {},
    clockStart = NOON
) {
    const store = new MemoryUsageStore();
    const clock = makeClock(clockStart);
    const app = makeApp(ai, env, { store, now: clock.now });
    return { ai, store, clock, app };
}

const transcribe = (app: ReturnType<typeof makeApp>, seconds: number) =>
    app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...AUTH, "content-type": "audio/wav" },
        payload: makeWav(seconds),
    });

const ask = (app: ReturnType<typeof makeApp>) =>
    app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: AUTH,
        payload: { question: "מה זה שיפוע?", transcript: LECTURE },
    });

const topics = (app: ReturnType<typeof makeApp>) =>
    app.inject({
        method: "POST",
        url: "/v1/quiz/topics",
        headers: AUTH,
        payload: { transcript: LECTURE },
    });

const question = (app: ReturnType<typeof makeApp>, quizSetId: string) =>
    app.inject({
        method: "POST",
        url: "/v1/quiz/question",
        headers: AUTH,
        payload: { quizSetId, transcript: LECTURE, topic: "נגזרות" },
    });

const usage = async (app: ReturnType<typeof makeApp>) =>
    (await app.inject({ method: "GET", url: "/v1/usage", headers: AUTH })).json();

test("audio quota: chunks are refused once today's minutes are used", async () => {
    const { ai, app } = setup(makeFakeAi(), { FREE_DAILY_AUDIO_MINUTES: "1" });

    assert.equal((await transcribe(app, 30)).statusCode, 200);
    assert.equal((await transcribe(app, 30)).statusCode, 200);

    const res = await transcribe(app, 5);
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().errorKind, "quota_exceeded");
    assert.equal(res.json().quota, "audio");
    assert.equal(res.json().resetsAt, NEXT_MIDNIGHT);
    assert.equal(ai.transcribeCalls.length, 2);
});

test("audio quota: a chunk that would cross the limit is refused whole", async () => {
    const { app } = setup(makeFakeAi(), { FREE_DAILY_AUDIO_MINUTES: "1" });

    assert.equal((await transcribe(app, 30)).statusCode, 200);
    assert.equal((await transcribe(app, 20)).statusCode, 200);
    assert.equal((await transcribe(app, 20)).statusCode, 429);
    // The remaining 10 seconds are still usable.
    assert.equal((await transcribe(app, 10)).statusCode, 200);
});

test("action quota: ask is refused once today's actions are used", async () => {
    const { ai, app } = setup(makeFakeAi(), { FREE_DAILY_AI_ACTIONS: "2" });

    assert.equal((await ask(app)).statusCode, 200);
    assert.equal((await ask(app)).statusCode, 200);

    const res = await ask(app);
    assert.equal(res.statusCode, 429);
    assert.deepEqual(
        { ...(res.json() as Record<string, unknown>), error: undefined },
        {
            ok: false,
            errorKind: "quota_exceeded",
            error: undefined,
            quota: "ai_actions",
            resetsAt: NEXT_MIDNIGHT,
        }
    );
    assert.equal(ai.chatCalls.length, 2);

    const summary = await app.inject({
        method: "POST",
        url: "/v1/summary",
        headers: AUTH,
        payload: { transcript: LECTURE },
    });
    assert.equal(summary.statusCode, 429);
});

test("quota resets at midnight Israel time", async () => {
    const { app, clock } = setup(makeFakeAi(), { FREE_DAILY_AI_ACTIONS: "1" });

    clock.set("2026-12-07T21:59:00Z"); // 23:59 Israel
    assert.equal((await ask(app)).statusCode, 200);
    assert.equal((await ask(app)).statusCode, 429);

    clock.set("2026-12-07T22:00:00Z"); // 00:00 Israel, Dec 8
    assert.equal((await ask(app)).statusCode, 200);
});

test("quota resetsAt is correct on the day DST starts", async () => {
    // 23:00 Israel daylight time on Fri 26 Mar 2027: next midnight is UTC+3.
    const { app } = setup(makeFakeAi(), { FREE_DAILY_AI_ACTIONS: "1" }, "2027-03-26T20:00:00Z");

    await ask(app);
    const res = await ask(app);
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().resetsAt, "2027-03-26T21:00:00.000Z");
});

test("a failed OpenAI call refunds the reservation", async () => {
    const failing = makeFakeAi({
        chatResult: { ok: false, errorKind: "upstream_failed", error: "boom" },
        transcribeResult: { ok: false, errorKind: "timeout", error: "slow" },
    });
    const { app } = setup(failing, { FREE_DAILY_AI_ACTIONS: "1", FREE_DAILY_AUDIO_MINUTES: "1" });

    assert.equal((await ask(app)).statusCode, 502);
    assert.equal((await ask(app)).statusCode, 502); // not 429: the action was refunded
    assert.equal((await transcribe(app, 30)).statusCode, 504);
    assert.equal((await transcribe(app, 30)).statusCode, 504);
    assert.equal((await transcribe(app, 30)).statusCode, 504);

    const body = await usage(app);
    assert.equal(body.aiActions.used, 0);
    assert.equal(body.audio.usedSeconds, 0);
});

test("quiz set: topics charges one action, then 5 questions, the 6th is refused", async () => {
    const { ai, app } = setup(quizAi());

    const topicsRes = await topics(app);
    assert.equal(topicsRes.statusCode, 200);
    const { quizSetId, topics: list } = topicsRes.json();
    assert.match(quizSetId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(list, ["נגזרות", "שיפוע"]);

    for (let i = 0; i < 5; i++) {
        const res = await question(app, quizSetId);
        assert.equal(res.statusCode, 200, `question ${i + 1}`);
    }

    const sixth = await question(app, quizSetId);
    assert.equal(sixth.statusCode, 409);
    assert.equal(sixth.json().errorKind, "quiz_set_invalid");
    assert.equal(sixth.json().reason, "exhausted");

    assert.equal((await usage(app)).aiActions.used, 1);
    assert.equal(ai.chatCalls.length, 6); // topics + 5 questions
});

test("quiz set: expires after 2 hours", async () => {
    const { app, clock } = setup(quizAi());
    const { quizSetId } = (await topics(app)).json();

    clock.advanceMs(2 * 60 * 60 * 1000 - 1000);
    assert.equal((await question(app, quizSetId)).statusCode, 200);

    clock.advanceMs(2000);
    const res = await question(app, quizSetId);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().reason, "expired");
});

test("quiz set: another user's set or an unknown id is refused", async () => {
    const { ai, app, store, clock } = setup(quizAi());
    const other = await store.findOrCreateUser("someone-else");
    const otherSet = await store.createQuizSet(other.id, clock.now(), new Date(0));

    const res = await question(app, otherSet);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().reason, "not_found");

    const unknown = await question(app, "00000000-0000-4000-8000-000000000000");
    assert.equal(unknown.json().reason, "not_found");

    assert.equal(ai.chatCalls.length, 0);
    assert.equal(store.quizSets.get(otherSet)?.questionsUsed, 0);
});

test("quiz question: quizSetId is required and must be a UUID", async () => {
    const { ai, app } = setup(quizAi());

    const missing = await app.inject({
        method: "POST",
        url: "/v1/quiz/question",
        headers: AUTH,
        payload: { transcript: LECTURE, topic: "נגזרות" },
    });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.json().errorKind, "invalid_request");

    const bad = await question(app, "not-a-uuid");
    assert.equal(bad.statusCode, 400);
    assert.equal(ai.chatCalls.length, 0);
});

test("quiz topics: not enough content refunds the action and returns no set", async () => {
    const { app } = setup(quizAi([]));

    const res = await topics(app);
    assert.deepEqual(res.json(), { ok: true, enoughContent: false });
    assert.equal((await usage(app)).aiActions.used, 0);
});

test("quiz topics: invalid model output refunds the action", async () => {
    const { app } = setup(makeFakeAi({ chatText: "not json" }));

    assert.equal((await topics(app)).statusCode, 502);
    assert.equal((await usage(app)).aiActions.used, 0);
});

test("quiz topics: refused when today's actions are used", async () => {
    const { ai, app } = setup(quizAi(), { FREE_DAILY_AI_ACTIONS: "1" });

    await ask(app);
    const res = await topics(app);
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().quota, "ai_actions");
    assert.equal(ai.chatCalls.length, 1);
});

test("quiz question: a failed call gives the question slot back", async () => {
    const { app, store } = setup(
        makeFakeAi({ chatResult: { ok: false, errorKind: "rate_limited", error: "429" } })
    );
    const quizSetId = await store.createQuizSet(
        await devUserId(store),
        new Date(NOON),
        new Date(0)
    );

    const res = await question(app, quizSetId);
    assert.equal(res.statusCode, 503);
    assert.equal(store.quizSets.get(quizSetId)?.questionsUsed, 0);
});

test("free tier paused: every paid endpoint refuses once the month's budget is spent", async () => {
    const { ai, app, store } = setup(quizAi(), { FREE_TIER_MONTHLY_BUDGET_USD: "50" });
    const quizSetId = await store.createQuizSet(
        await devUserId(store),
        new Date(NOON),
        new Date(0)
    );
    store.monthly.set("2026-12-01", 50);

    for (const res of [await ask(app), await transcribe(app, 5), await topics(app), await question(app, quizSetId)]) {
        assert.equal(res.statusCode, 429);
        assert.equal(res.json().errorKind, "free_tier_paused");
        assert.equal(res.json().resetsAt, NEXT_MONTH);
    }

    assert.equal(ai.chatCalls.length, 0);
    assert.equal(ai.transcribeCalls.length, 0);
    assert.equal(store.quizSets.get(quizSetId)?.questionsUsed, 0);

    const body = await usage(app);
    assert.equal(body.freeTierPaused, true);
    assert.equal(body.freeTierResetsAt, NEXT_MONTH);
});

test("free tier: last month's spend does not pause this month", async () => {
    const { app, store } = setup();
    store.monthly.set("2026-11-01", 1000);

    assert.equal((await ask(app)).statusCode, 200);
});

test("estimated cost is added to the user's day and the month", async () => {
    const ai = makeFakeAi({
        chatUsage: {
            promptTokens: 1_000_000,
            cachedPromptTokens: 400_000,
            completionTokens: 100_000,
            reasoningTokens: 50_000,
        },
    });
    const { app, store } = setup(ai);
    const userId = await devUserId(store);

    await ask(app); // 0.6M × $0.10 + 0.4M × $0.01 + 0.1M × $0.50 = $0.114
    await transcribe(app, 30); // 0.5 min × $0.0045 = $0.00225

    const expected = 0.114 + 0.00225;
    assert.ok(Math.abs((store.monthly.get("2026-12-01") ?? 0) - expected) < 1e-9);
    assert.ok(Math.abs((store.daily.get(`${userId}|2026-12-07`)?.estCostUsd ?? 0) - expected) < 1e-9);
});

test("GET /v1/usage reports today's usage and limits, without costs", async () => {
    const { app } = setup(makeFakeAi());

    await transcribe(app, 30);
    await ask(app);

    const body = await usage(app);
    assert.deepEqual(body, {
        ok: true,
        plan: "free",
        day: "2026-12-07",
        resetsAt: NEXT_MIDNIGHT,
        audio: { usedSeconds: 30, limitSeconds: 3600 },
        aiActions: { used: 1, limit: 15 },
        boardFrames: { used: 0, limit: 300 },
        freeTierPaused: false,
    });

    const unauthenticated = await app.inject({ method: "GET", url: "/v1/usage" });
    assert.equal(unauthenticated.statusCode, 401);
});

test("parallel requests never exceed the daily limit", async () => {
    const { ai, app } = setup(makeFakeAi(), { FREE_DAILY_AI_ACTIONS: "15" });

    const results = await Promise.all(Array.from({ length: 30 }, () => ask(app)));
    const ok = results.filter((r) => r.statusCode === 200).length;

    assert.equal(ok, 15);
    assert.equal(ai.chatCalls.length, 15);
});
