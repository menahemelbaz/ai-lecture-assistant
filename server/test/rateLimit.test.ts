// Rate limits: per signed-in user on secured routes, per IP on sign-in and on
// requests that are not signed in.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FixedWindowLimiter } from "../src/rateLimit.js";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { AUTH, makeApp, makeClock, makeFakeAi, makeIdToken, TEST_ENV, TEST_NONCE } from "./helpers.js";

type App = ReturnType<typeof makeApp>;
type Clock = ReturnType<typeof makeClock>;

const START = "2026-12-12T10:00:00.000Z";

async function signIn(app: App, clock: Clock, remoteAddress = "203.0.113.1", sub = "109876543210") {
    return app.inject({
        method: "POST",
        url: "/v1/auth/google",
        remoteAddress,
        payload: {
            idToken: await makeIdToken({ sub, issuedAt: Math.floor(clock.now().getTime() / 1000) }),
            nonce: TEST_NONCE,
        },
    });
}

function assertRateLimited(res: { statusCode: number; headers: Record<string, unknown>; json(): any }) {
    assert.equal(res.statusCode, 429);
    assert.equal(res.json().ok, false);
    assert.equal(res.json().errorKind, "rate_limited");
    assert.equal(typeof res.json().error, "string");
    const retryAfter = Number(res.headers["retry-after"]);
    assert.ok(retryAfter >= 1 && retryAfter <= 60, String(retryAfter));
    assert.equal(res.json().retryAfterSeconds, retryAfter);
}

test("limiter: allows the limit, refuses with the time left, resets after the window", () => {
    const limiter = new FixedWindowLimiter(3, 60_000);
    const t = 1_000_000;

    for (let i = 0; i < 3; i += 1) {
        assert.deepEqual(limiter.hit("a", t + i), { allowed: true });
    }

    assert.deepEqual(limiter.hit("a", t + 20_000), { allowed: false, retryAfterSeconds: 40 });
    assert.deepEqual(limiter.hit("b", t + 20_000), { allowed: true });
    assert.deepEqual(limiter.hit("a", t + 60_000), { allowed: true });
});

test("limiter: keys of ended windows are swept", () => {
    const limiter = new FixedWindowLimiter(1, 60_000);

    for (let i = 0; i < 100; i += 1) {
        limiter.hit(`ip-${i}`, 0);
    }

    assert.equal(limiter.size, 100);
    limiter.hit("late", 120_000);
    assert.equal(limiter.size, 1);
});

test("default limits leave headroom for normal use", () => {
    const { rateLimits } = loadConfig(TEST_ENV);
    assert.equal(rateLimits.windowMs, 60_000);
    assert.equal(rateLimits.perUser, 60);
    assert.equal(rateLimits.signInPerIp, 20);
    assert.equal(rateLimits.unauthenticatedPerIp, 60);
    assert.throws(() => loadConfig({ ...TEST_ENV, RATE_LIMIT_PER_USER_PER_MINUTE: "0" }), /positive/);
});

test("per user: secured requests over the limit get 429 rate_limited with Retry-After", async () => {
    const clock = makeClock(START);
    const app = makeApp(makeFakeAi(), { RATE_LIMIT_PER_USER_PER_MINUTE: "3" }, { now: clock.now });
    const alice = { authorization: `Bearer ${(await signIn(app, clock)).json().sessionToken}` };
    const bob = {
        authorization: `Bearer ${(await signIn(app, clock, "203.0.113.1", "bob")).json().sessionToken}`,
    };

    for (let i = 0; i < 3; i += 1) {
        assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers: alice })).statusCode, 200);
    }

    assertRateLimited(await app.inject({ method: "GET", url: "/v1/usage", headers: alice }));
    // Feature routes count against the same budget, before any OpenAI call.
    const ask = await app.inject({
        method: "POST",
        url: "/v1/ask",
        headers: alice,
        payload: { question: "q", transcript: "t" },
    });
    assertRateLimited(ask);

    // Another user on the same IP is not affected.
    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers: bob })).statusCode, 200);

    clock.advanceMs(60_000);
    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers: alice })).statusCode, 200);
});

test("per user: a rate-limited request costs no quota and reaches no model", async () => {
    const clock = makeClock(START);
    const ai = makeFakeAi();
    const store = new MemoryUsageStore();
    const app = makeApp(ai, { RATE_LIMIT_PER_USER_PER_MINUTE: "1" }, { store, now: clock.now });
    const payload = { question: "q", transcript: "היום נדבר על נגזרות." };

    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers: AUTH, payload })).statusCode, 200);
    assertRateLimited(await app.inject({ method: "POST", url: "/v1/ask", headers: AUTH, payload }));
    assert.equal(ai.chatCalls.length, 1);

    const devId = (await store.findOrCreateUser("dev")).id;
    assert.equal((await store.getDailyUsage(devId, "2026-12-12")).aiActions, 1);
});

test("per IP: sign-in attempts over the limit get 429; another IP is not affected", async () => {
    const clock = makeClock(START);
    const app = makeApp(makeFakeAi(), { RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE: "2" }, { now: clock.now });

    assert.equal((await signIn(app, clock)).statusCode, 200);
    assert.equal((await signIn(app, clock)).statusCode, 200);
    assertRateLimited(await signIn(app, clock));
    assert.equal((await signIn(app, clock, "198.51.100.7")).statusCode, 200);

    clock.advanceMs(60_000);
    assert.equal((await signIn(app, clock)).statusCode, 200);
});

test("per IP: requests that fail sign-in are limited, signed-in users on that IP are not", async () => {
    const clock = makeClock(START);
    const app = makeApp(
        makeFakeAi(),
        { RATE_LIMIT_UNAUTHENTICATED_PER_IP_PER_MINUTE: "2" },
        { now: clock.now }
    );
    const ip = "203.0.113.9";
    const session = { authorization: `Bearer ${(await signIn(app, clock, ip)).json().sessionToken}` };
    const bad = { authorization: `Bearer ${"A".repeat(43)}` };

    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers: bad, remoteAddress: ip })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", remoteAddress: ip })).statusCode, 401);
    assertRateLimited(await app.inject({ method: "GET", url: "/v1/usage", headers: bad, remoteAddress: ip }));
    // /v1/config is static and never limited, even for a limited IP.
    assert.equal((await app.inject({ method: "GET", url: "/v1/config", remoteAddress: ip })).statusCode, 200);

    assert.equal(
        (await app.inject({ method: "GET", url: "/v1/usage", headers: session, remoteAddress: ip })).statusCode,
        200
    );
    // /health is never limited.
    assert.equal((await app.inject({ method: "GET", url: "/health", remoteAddress: ip })).statusCode, 200);
});
