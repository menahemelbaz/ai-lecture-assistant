// Google sign-in, sessions, logout and the optional dev token. Tokens are
// signed with a locally generated key; nothing calls Google.

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import {
    AUTH,
    makeApp,
    makeClock,
    makeFakeAi,
    makeIdToken,
    strangerKey,
    TEST_ENV,
    TEST_NONCE,
    type IdTokenOptions,
} from "./helpers.js";

type App = ReturnType<typeof makeApp>;

async function signIn(app: App, token: IdTokenOptions = {}, nonce = TEST_NONCE) {
    return app.inject({
        method: "POST",
        url: "/v1/auth/google",
        payload: { idToken: await makeIdToken(token), nonce },
    });
}

function bearer(token: string) {
    return { authorization: `Bearer ${token}` };
}

async function rejected(token: IdTokenOptions, nonce = TEST_NONCE) {
    const store = new MemoryUsageStore();
    const app = makeApp(makeFakeAi(), {}, { store });
    const res = await signIn(app, token, nonce);

    assert.equal(res.statusCode, 401);
    assert.equal(res.json().errorKind, "invalid_google_token");
    assert.equal(res.json().sessionToken, undefined);
    assert.equal(store.sessions.size, 0);
    assert.equal(store.users.size, 0);
}

test("a valid Google token creates a session that works on /v1/usage", async () => {
    const store = new MemoryUsageStore();
    const clock = makeClock(new Date().toISOString());
    const app = makeApp(makeFakeAi(), {}, { store, now: clock.now });

    const res = await signIn(app, { email: "a@example.com" });
    assert.equal(res.statusCode, 200);

    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.email, "a@example.com");
    assert.match(body.sessionToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(
        new Date(body.expiresAt).getTime(),
        clock.now().getTime() + 30 * 24 * 60 * 60 * 1000
    );

    // Only the hash is stored, never the token itself.
    assert.equal(store.sessions.size, 1);
    assert.ok(![...store.sessions.keys()].some((k) => k.includes(body.sessionToken)));

    const usage = await app.inject({ method: "GET", url: "/v1/usage", headers: bearer(body.sessionToken) });
    assert.equal(usage.statusCode, 200);
    assert.equal(usage.json().plan, "free");

    // The user is keyed by Google's sub, with the email stored.
    const user = store.users.get("109876543210");
    assert.ok(user);
    assert.equal(store.emails.get(user.id), "a@example.com");
});

test("signing in again keeps the user and updates the email", async () => {
    const store = new MemoryUsageStore();
    const app = makeApp(makeFakeAi(), {}, { store });

    const first = await signIn(app, { email: "old@example.com" });
    const second = await signIn(app, { email: "new@example.com" });
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);

    assert.equal(store.users.size, 1);
    const user = store.users.get("109876543210")!;
    assert.equal(store.emails.get(user.id), "new@example.com");

    // Both sessions are valid (e.g. two browsers).
    for (const res of [first, second]) {
        const usage = await app.inject({
            method: "GET",
            url: "/v1/usage",
            headers: bearer(res.json().sessionToken),
        });
        assert.equal(usage.statusCode, 200);
    }
});

test("wrong audience is rejected", () => rejected({ audience: "someone-else.apps.googleusercontent.com" }));

test("wrong issuer is rejected", () => rejected({ issuer: "https://evil.example.com" }));

test("both Google issuer spellings are accepted", async () => {
    const app = makeApp(makeFakeAi());
    assert.equal((await signIn(app, { issuer: "accounts.google.com" })).statusCode, 200);
    assert.equal((await signIn(app, { issuer: "https://accounts.google.com" })).statusCode, 200);
});

test("an expired token is rejected", () => {
    const issuedAt = Math.floor(Date.now() / 1000) - 7200;
    return rejected({ issuedAt, expiresAt: issuedAt + 3600 });
});

test("an unverified email is rejected", async () => {
    await rejected({ emailVerified: false });
    await rejected({ emailVerified: "true" });
    await rejected({ emailVerified: undefined });
});

test("a nonce mismatch is rejected", () => rejected({ nonce: "another-nonce-0123456789" }));

test("a token signed with another key is rejected", () => rejected({ signingKey: strangerKey }));

test("malformed sign-in bodies are rejected before verification", async () => {
    const app = makeApp(makeFakeAi());
    const idToken = await makeIdToken();
    const cases: [unknown, number][] = [
        [{}, 400],
        [{ idToken }, 400],
        [{ nonce: TEST_NONCE }, 400],
        [{ idToken: 123, nonce: TEST_NONCE }, 400],
        [{ idToken: "not-a-jwt", nonce: TEST_NONCE }, 400],
        [{ idToken, nonce: "short" }, 400],
        [{ idToken, nonce: "has spaces in it 0123456789" }, 400],
        [{ idToken, nonce: TEST_NONCE, extra: 1 }, 400],
        [{ idToken: `${idToken}.${"a".repeat(5000)}`, nonce: TEST_NONCE }, 413],
        [{ idToken, nonce: "n".repeat(129) }, 413],
    ];

    for (const [payload, status] of cases) {
        const res = await app.inject({ method: "POST", url: "/v1/auth/google", payload: payload as object });
        assert.equal(res.statusCode, status, JSON.stringify(payload).slice(0, 80));
    }

    const huge = await app.inject({
        method: "POST",
        url: "/v1/auth/google",
        payload: { idToken: "a".repeat(20_000), nonce: TEST_NONCE },
    });
    assert.equal(huge.statusCode, 413);
});

test("an expired session gets 401", async () => {
    const clock = makeClock(new Date().toISOString());
    const app = makeApp(makeFakeAi(), { SESSION_TTL_DAYS: "1" }, { now: clock.now });

    const { sessionToken } = (await signIn(app)).json();
    const headers = bearer(sessionToken);

    clock.advanceMs(24 * 60 * 60 * 1000 - 1000);
    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers })).statusCode, 200);

    clock.advanceMs(1000);
    const res = await app.inject({ method: "GET", url: "/v1/usage", headers });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().errorKind, "unauthorized");
});

test("signing in deletes the user's expired sessions only", async () => {
    const store = new MemoryUsageStore();
    const clock = makeClock(new Date().toISOString());
    const app = makeApp(makeFakeAi(), { SESSION_TTL_DAYS: "1" }, { store, now: clock.now });

    await signIn(app);
    await signIn(app, { sub: "other-user" });
    clock.advanceMs(2 * 24 * 60 * 60 * 1000);
    // Tokens are checked against the real clock; issue one valid now.
    await signIn(app);

    // The first user's expired session is gone; the other user's stays until
    // that user signs in again.
    assert.equal(store.sessions.size, 2);
});

test("logout makes the session token stop working", async () => {
    const store = new MemoryUsageStore();
    const app = makeApp(makeFakeAi(), {}, { store });

    const { sessionToken } = (await signIn(app)).json();
    const headers = bearer(sessionToken);

    const out = await app.inject({ method: "POST", url: "/v1/auth/logout", headers });
    assert.equal(out.statusCode, 200);
    assert.deepEqual(out.json(), { ok: true });
    assert.equal(store.sessions.size, 0);

    assert.equal((await app.inject({ method: "GET", url: "/v1/usage", headers })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/auth/logout", headers })).statusCode, 401);
});

test("logout with the dev token just returns ok", async () => {
    const app = makeApp(makeFakeAi());
    const res = await app.inject({ method: "POST", url: "/v1/auth/logout", headers: AUTH });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
});

test("the dev token works when set and is rejected when unset", async () => {
    const withDev = makeApp(makeFakeAi());
    assert.equal((await withDev.inject({ method: "GET", url: "/v1/usage", headers: AUTH })).statusCode, 200);

    const withoutDev = makeApp(makeFakeAi(), { DEV_AUTH_TOKEN: undefined });
    const res = await withoutDev.inject({ method: "GET", url: "/v1/usage", headers: AUTH });
    assert.equal(res.statusCode, 401);

    // Sign-in still works without a dev token.
    const { sessionToken } = (await signIn(withoutDev)).json();
    assert.equal(
        (await withoutDev.inject({ method: "GET", url: "/v1/usage", headers: bearer(sessionToken) })).statusCode,
        200
    );
});

test("DEV_AUTH_TOKEN is optional, still at least 32 chars when set; GOOGLE_CLIENT_ID is required", () => {
    assert.equal(loadConfig({ ...TEST_ENV, DEV_AUTH_TOKEN: undefined }).devAuthToken, null);
    assert.equal(loadConfig({ ...TEST_ENV, DEV_AUTH_TOKEN: "" }).devAuthToken, null);
    assert.throws(() => loadConfig({ ...TEST_ENV, DEV_AUTH_TOKEN: "short" }), /32/);

    const { GOOGLE_CLIENT_ID: _omit, ...rest } = TEST_ENV;
    assert.throws(() => loadConfig(rest), /GOOGLE_CLIENT_ID/);

    assert.equal(loadConfig(TEST_ENV).auth.sessionTtlMs, 30 * 24 * 60 * 60 * 1000);
});

test("unknown or malformed bearer tokens get 401", async () => {
    const app = makeApp(makeFakeAi());

    for (const authorization of [
        "Bearer " + "A".repeat(43),
        "Bearer",
        "Basic abc",
        `Bearer ${"t".repeat(40)} extra`,
    ]) {
        const res = await app.inject({ method: "GET", url: "/v1/usage", headers: { authorization } });
        assert.equal(res.statusCode, 401, authorization);
    }
});

test("two different Google users get separate quotas", async () => {
    const ai = makeFakeAi();
    const app = makeApp(ai, { FREE_DAILY_AI_ACTIONS: "1" });
    const payload = { question: "q", transcript: "היום נדבר על נגזרות." };

    const alice = bearer((await signIn(app, { sub: "alice", email: "alice@example.com" })).json().sessionToken);
    const bob = bearer((await signIn(app, { sub: "bob", email: "bob@example.com" })).json().sessionToken);

    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers: alice, payload })).statusCode, 200);

    const aliceAgain = await app.inject({ method: "POST", url: "/v1/ask", headers: alice, payload });
    assert.equal(aliceAgain.statusCode, 429);
    assert.equal(aliceAgain.json().errorKind, "quota_exceeded");

    assert.equal((await app.inject({ method: "POST", url: "/v1/ask", headers: bob, payload })).statusCode, 200);

    const aliceUsage = await app.inject({ method: "GET", url: "/v1/usage", headers: alice });
    const bobUsage = await app.inject({ method: "GET", url: "/v1/usage", headers: bob });
    assert.equal(aliceUsage.json().aiActions.used, 1);
    assert.equal(bobUsage.json().aiActions.used, 1);
    assert.equal(ai.chatCalls.length, 2);
});

test("Google's keys being unreachable is 503, not invalid_google_token", async () => {
    const { buildApp } = await import("../src/app.js");
    const { createGoogleTokenVerifier } = await import("../src/google.js");

    const app = buildApp({
        config: loadConfig(TEST_ENV),
        ai: makeFakeAi(),
        store: new MemoryUsageStore(),
        googleVerifier: createGoogleTokenVerifier({
            clientId: TEST_ENV.GOOGLE_CLIENT_ID,
            keys: async () => {
                throw new TypeError("fetch failed");
            },
        }),
        logger: false,
    });

    const res = await signIn(app);
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().errorKind, "service_busy");
});
