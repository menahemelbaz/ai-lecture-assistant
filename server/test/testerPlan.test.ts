// The "tester" plan: its own daily limits, outside the monthly free-tier
// budget. Usage is seeded in the in-memory store instead of making hundreds of
// requests.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { AUTH, devUserId, makeApp, makeClock, makeFakeAi, makeWav } from "./helpers.js";

const NOON = "2026-12-24T10:00:00Z";
const DAY = "2026-12-24";
const MONTH = "2026-12-01";
const NEXT_MIDNIGHT = "2026-12-24T22:00:00.000Z";

const FREE_LIMITS = { audioSeconds: 60 * 60, aiActions: 15, boardFrames: 300 };
const TESTER_LIMITS = { audioSeconds: 1440 * 60, aiActions: 500, boardFrames: 5000 };

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);

/** The signed-in user has `plan` in the database and has already used `used`. */
async function setup(plan: string, used?: typeof FREE_LIMITS) {
  const ai = makeFakeAi({
    // Valid for /v1/board, and any text will do for /v1/ask.
    chatText: JSON.stringify({ hasContent: true, kind: "slide", text: "x" }),
    chatUsage: {
      promptTokens: 1_000_000,
      cachedPromptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
    },
  });
  const store = new MemoryUsageStore();
  const app = makeApp(ai, {}, { store, now: makeClock(NOON).now });
  const userId = await devUserId(store);
  (await store.findOrCreateUser("dev")).plan = plan;

  if (used) {
    store.daily.set(`${userId}|${DAY}`, { ...used, estCostUsd: 0 });
  }

  return { ai, store, app, userId };
}

type App = ReturnType<typeof makeApp>;

/** One request per daily counter: audio, AI actions, board frames. */
async function callEach(app: App) {
  return {
    audio: await app.inject({
      method: "POST",
      url: "/v1/transcribe",
      headers: { ...AUTH, "content-type": "audio/wav" },
      payload: makeWav(30),
    }),
    ai_actions: await app.inject({
      method: "POST",
      url: "/v1/ask",
      headers: AUTH,
      payload: { question: "q", transcript: "t" },
    }),
    board_frames: await app.inject({
      method: "POST",
      url: "/v1/board",
      headers: AUTH,
      payload: { image: JPEG.toString("base64"), mimeType: "image/jpeg" },
    }),
  };
}

async function assertAllRefused(app: App) {
  for (const [quota, res] of Object.entries(await callEach(app))) {
    assert.equal(res.statusCode, 429, quota);
    assert.equal(res.json().errorKind, "quota_exceeded");
    assert.equal(res.json().quota, quota);
    assert.equal(res.json().resetsAt, NEXT_MIDNIGHT);
  }
}

const usage = async (app: App) =>
  (await app.inject({ method: "GET", url: "/v1/usage", headers: AUTH })).json();

test("tester: passes the free audio, AI action and board limits", async () => {
  const { app } = await setup("tester", FREE_LIMITS);

  for (const [quota, res] of Object.entries(await callEach(app))) {
    assert.equal(res.statusCode, 200, quota);
  }
});

test("tester: refused at the tester limits", async () => {
  const { ai, app } = await setup("tester", TESTER_LIMITS);

  await assertAllRefused(app);
  assert.equal(ai.chatCalls.length, 0);
  assert.equal(ai.transcribeCalls.length, 0);
});

test("tester: works when the free-tier budget is spent; cost goes to the day only", async () => {
  const { store, app, userId } = await setup("tester");
  store.monthly.set(MONTH, 50);

  for (const [quota, res] of Object.entries(await callEach(app))) {
    assert.equal(res.statusCode, 200, quota);
  }

  // 0.5 min × $0.0045, plus two chat calls of 1M input tokens × $0.10.
  const expected = 0.00225 + 0.2;
  const cost = store.daily.get(`${userId}|${DAY}`)?.estCostUsd ?? 0;
  assert.ok(Math.abs(cost - expected) < 1e-9, `daily cost ${cost}`);
  assert.equal(store.monthly.get(MONTH), 50);
});

test("tester: GET /v1/usage returns the plan and its limits, never paused", async () => {
  const { store, app } = await setup("tester");
  store.monthly.set(MONTH, 50);

  assert.deepEqual(await usage(app), {
    ok: true,
    plan: "tester",
    day: DAY,
    resetsAt: NEXT_MIDNIGHT,
    audio: { usedSeconds: 0, limitSeconds: 86400 },
    aiActions: { used: 0, limit: 500 },
    boardFrames: { used: 0, limit: 5000 },
    freeTierPaused: false,
  });
});

test("an unknown plan value gets the free plan and its limits", async () => {
  const { ai, app } = await setup("no-such-plan", FREE_LIMITS);

  await assertAllRefused(app);
  assert.equal(ai.chatCalls.length, 0);
  assert.equal(ai.transcribeCalls.length, 0);

  const body = await usage(app);
  assert.equal(body.plan, "free");
  assert.equal(body.audio.limitSeconds, FREE_LIMITS.audioSeconds);
  assert.equal(body.aiActions.limit, FREE_LIMITS.aiActions);
  assert.equal(body.boardFrames.limit, FREE_LIMITS.boardFrames);
});
