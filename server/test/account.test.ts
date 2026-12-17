// DELETE /v1/account: what is deleted, and that deleting and signing in again
// the same day does not reset the daily quota.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { AUTH, makeApp, makeClock, makeFakeAi, makeIdToken, makeWav, TEST_NONCE } from "./helpers.js";

type App = ReturnType<typeof makeApp>;
type Clock = ReturnType<typeof makeClock>;

// 12:00 Israel time (UTC+2 in December).
const NOON = "2026-12-12T10:00:00.000Z";
const ASK = { question: "q", transcript: "היום נדבר על נגזרות." };

async function signIn(app: App, clock: Clock, sub = "109876543210") {
    const res = await app.inject({
        method: "POST",
        url: "/v1/auth/google",
        payload: {
            idToken: await makeIdToken({ sub, issuedAt: Math.floor(clock.now().getTime() / 1000) }),
            nonce: TEST_NONCE,
        },
    });
    assert.equal(res.statusCode, 200);
    return { authorization: `Bearer ${res.json().sessionToken}` };
}

function setup(env: Record<string, string> = {}) {
    const store = new MemoryUsageStore();
    const clock = makeClock(NOON);
    const app = makeApp(makeFakeAi(), env, { store, now: clock.now });
    return { store, clock, app };
}

function deleteAccount(app: App, headers: Record<string, string>) {
    return app.inject({ method: "DELETE", url: "/v1/account", headers });
}

function usage(app: App, headers: Record<string, string>) {
    return app.inject({ method: "GET", url: "/v1/usage", headers });
}

test("deleting the account removes all of the user's rows; the monthly total stays", async () => {
    const { store, clock, app } = setup();
    const headers = await signIn(app, clock);
    const otherUser = await signIn(app, clock, "someone-else");

    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK })).statusCode, 200);
    const userId = store.users.get("109876543210")!.id;
    await store.createQuizSet(userId, clock.now(), new Date(0));
    await store.recordCost(userId, "2026-12-12", "2026-12-01", 0.5, true);
    // A second session of the same user (another device).
    const secondDevice = await signIn(app, clock);

    const res = await deleteAccount(app, headers);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });

    assert.equal(store.users.has("109876543210"), false);
    assert.equal(store.emails.has(userId), false);
    assert.ok(![...store.sessions.values()].some((s) => s.userId === userId));
    assert.ok(![...store.daily.keys()].some((k) => k.startsWith(`${userId}|`)));
    assert.ok(![...store.quizSets.values()].some((s) => s.userId === userId));
    assert.equal(await store.getFreeTierSpend("2026-12-01"), 0.5);

    // Every session of the user stops working; other users are untouched.
    assert.equal((await usage(app, headers)).statusCode, 401);
    assert.equal((await usage(app, secondDevice)).statusCode, 401);
    assert.equal((await deleteAccount(app, headers)).statusCode, 401);
    assert.equal((await usage(app, otherUser)).statusCode, 200);
});

test("the kept usage holds no email or user id, only a hash of the Google subject", async () => {
    const { store, clock, app } = setup();
    const headers = await signIn(app, clock);
    await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK });
    await deleteAccount(app, headers);

    assert.equal(store.deletedUsage.size, 1);
    const [key] = store.deletedUsage.keys();
    assert.match(key, /^[0-9a-f]{64}\|2026-12-12$/);
    assert.ok(!key.includes("109876543210"));
});

test("signing in again the same day keeps today's usage", async () => {
    const { store, clock, app } = setup({ FREE_DAILY_AI_ACTIONS: "2" });
    let headers = await signIn(app, clock);

    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK })).statusCode, 200);
    const audio = await app.inject({
        method: "POST",
        url: "/v1/transcribe",
        headers: { ...headers, "content-type": "audio/wav" },
        payload: makeWav(10),
    });
    assert.equal(audio.statusCode, 200);

    await deleteAccount(app, headers);
    clock.advanceMs(60 * 60 * 1000);
    headers = await signIn(app, clock);

    const body = (await usage(app, headers)).json();
    assert.equal(body.aiActions.used, 1);
    assert.equal(body.audio.usedSeconds, 10);
    assert.equal(store.deletedUsage.size, 0);

    // One action left, then the quota is used up as before the deletion.
    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK })).statusCode, 200);
    const refused = await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK });
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().errorKind, "quota_exceeded");

    // Deleting a second time the same day keeps the full day's usage.
    await deleteAccount(app, headers);
    headers = await signIn(app, clock);
    assert.equal((await usage(app, headers)).json().aiActions.used, 2);
});

test("after midnight Israel time a new sign-in starts fresh and old rows are removed", async () => {
    const { store, clock, app } = setup();
    let headers = await signIn(app, clock);
    await app.inject({ method: "POST", url: "/v1/ask", headers, payload: ASK });
    await deleteAccount(app, headers);
    assert.equal(store.deletedUsage.size, 1);

    // 00:30 on Dec 13 in Israel.
    clock.set("2026-12-12T22:30:00.000Z");
    headers = await signIn(app, clock);

    assert.equal((await usage(app, headers)).json().aiActions.used, 0);
    assert.equal(store.deletedUsage.size, 0);
});

test("an account with no usage today leaves nothing behind", async () => {
    const { store, clock, app } = setup();
    const headers = await signIn(app, clock);
    assert.equal((await deleteAccount(app, headers)).statusCode, 200);
    assert.equal(store.deletedUsage.size, 0);
    assert.equal(store.users.size, 0);
});

test("the dev-token user cannot be deleted", async () => {
    const { store, app } = setup();
    const res = await deleteAccount(app, AUTH);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().errorKind, "invalid_request");
    assert.equal(store.users.has("dev"), true);
});

test("board frames used today survive deleting the account and signing in again", async () => {
    const { store, clock, app } = setup({ FREE_DAILY_BOARD_FRAMES: "300" });
    let headers = await signIn(app, clock);
    const userId = store.users.get("109876543210")!.id;
    assert.equal(await store.reserve(userId, "2026-12-12", "board_frames", 7, 300), true);

    await deleteAccount(app, headers);
    const [kept] = store.deletedUsage.values();
    assert.equal(kept.boardFrames, 7);

    headers = await signIn(app, clock);
    assert.deepEqual((await usage(app, headers)).json().boardFrames, { used: 7, limit: 300 });
    assert.equal(store.deletedUsage.size, 0);
});
