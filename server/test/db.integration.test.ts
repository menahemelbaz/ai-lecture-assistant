// Postgres integration tests. Run only when TEST_DATABASE_URL is set, e.g.:
//   TEST_DATABASE_URL=postgres://localhost/lecture_assistant_test npm test
// The database is wiped (all tables dropped) before the tests: never point it
// at a database with real data.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { runMigrations } from "../src/db/migrate.js";
import { PgUsageStore } from "../src/db/pgStore.js";
import { createPool } from "../src/db/pool.js";

const url = process.env.TEST_DATABASE_URL;

describe("Postgres store", { skip: !url && "TEST_DATABASE_URL is not set" }, () => {
    const pool = url ? createPool({ url, ssl: false, poolMax: 20 }) : null;
    const store = pool ? new PgUsageStore(pool) : null;

    before(async () => {
        await pool!.query(
            "DROP TABLE IF EXISTS quiz_sets, daily_usage, monthly_spend, users, schema_migrations CASCADE"
        );
    });

    after(async () => {
        await store?.close();
    });

    test("migrations apply cleanly, and a second run applies nothing", async () => {
        const first = await runMigrations(pool!);
        assert.deepEqual(first, ["001_initial.sql"]);

        const second = await runMigrations(pool!);
        assert.deepEqual(second, []);

        // Two instances starting together: the advisory lock serializes them.
        const parallel = await Promise.all([runMigrations(pool!), runMigrations(pool!)]);
        assert.deepEqual(parallel, [[], []]);
    });

    test("findOrCreateUser returns the same user every time", async () => {
        const a = await store!.findOrCreateUser("dev");
        const b = await store!.findOrCreateUser("dev");
        assert.equal(a.id, b.id);
        assert.equal(a.plan, "free");
    });

    test("30 parallel reservations against a limit of 15 never exceed it", async () => {
        const user = await store!.findOrCreateUser("concurrency");
        const day = "2026-12-07";

        const results = await Promise.all(
            Array.from({ length: 30 }, () => store!.reserve(user.id, day, "ai_actions", 1, 15))
        );

        assert.equal(results.filter(Boolean).length, 15);
        assert.equal((await store!.getDailyUsage(user.id, day)).aiActions, 15);
    });

    test("parallel audio reservations stay within the limit", async () => {
        const user = await store!.findOrCreateUser("audio");
        const day = "2026-12-07";

        // 3600 s limit, 150 chunks of 29.995 s: at most 120 fit.
        const results = await Promise.all(
            Array.from({ length: 150 }, () =>
                store!.reserve(user.id, day, "audio_seconds", 29.995, 3600)
            )
        );

        const ok = results.filter(Boolean).length;
        assert.equal(ok, 120);
        assert.ok((await store!.getDailyUsage(user.id, day)).audioSeconds <= 3600);
    });

    test("an amount over the limit is refused even on the first request", async () => {
        const user = await store!.findOrCreateUser("first-too-big");
        assert.equal(await store!.reserve(user.id, "2026-12-07", "audio_seconds", 31, 30), false);
        assert.equal((await store!.getDailyUsage(user.id, "2026-12-07")).audioSeconds, 0);
    });

    test("refund gives the amount back and never goes below zero", async () => {
        const user = await store!.findOrCreateUser("refund");
        const day = "2026-12-07";

        assert.equal(await store!.reserve(user.id, day, "ai_actions", 1, 1), true);
        assert.equal(await store!.reserve(user.id, day, "ai_actions", 1, 1), false);

        await store!.refund(user.id, day, "ai_actions", 1);
        assert.equal(await store!.reserve(user.id, day, "ai_actions", 1, 1), true);

        await store!.refund(user.id, day, "audio_seconds", 100);
        assert.equal((await store!.getDailyUsage(user.id, day)).audioSeconds, 0);
    });

    test("monthly spend accumulates for free-tier users only", async () => {
        const user = await store!.findOrCreateUser("spend");
        const month = "2026-12-01";

        await Promise.all(
            Array.from({ length: 20 }, () =>
                store!.recordCost(user.id, "2026-12-07", month, 0.00225, true)
            )
        );
        await store!.recordCost(user.id, "2026-12-08", month, 0.114, true);
        await store!.recordCost(user.id, "2026-12-08", month, 5, false);

        const spend = await store!.getFreeTierSpend(month);
        assert.ok(Math.abs(spend - (20 * 0.00225 + 0.114)) < 1e-8);
        assert.equal(await store!.getFreeTierSpend("2027-01-01"), 0);

        const { rows } = await pool!.query(
            "SELECT est_cost_usd FROM daily_usage WHERE user_id = $1 AND day = '2026-12-08'",
            [user.id]
        );
        assert.ok(Math.abs(Number(rows[0].est_cost_usd) - 5.114) < 1e-8);
    });

    test("quiz sets: 5 parallel-safe slots, ownership, expiry, refund", async () => {
        const user = await store!.findOrCreateUser("quiz");
        const other = await store!.findOrCreateUser("quiz-other");
        const now = new Date("2026-12-07T10:00:00Z");
        const setId = await store!.createQuizSet(user.id, now, new Date(0));
        const createdAfter = new Date(now.getTime() - 2 * 60 * 60 * 1000);

        const slots = await Promise.all(
            Array.from({ length: 8 }, () => store!.useQuizQuestion(setId, user.id, createdAfter, 5))
        );
        assert.equal(slots.filter((s) => s.ok).length, 5);
        assert.deepEqual(slots.find((s) => !s.ok), { ok: false, reason: "exhausted" });

        await store!.refundQuizQuestion(setId, user.id);
        assert.equal((await store!.useQuizQuestion(setId, user.id, createdAfter, 5)).ok, true);

        assert.deepEqual(await store!.useQuizQuestion(setId, other.id, createdAfter, 5), {
            ok: false,
            reason: "not_found",
        });

        const later = new Date(now.getTime() + 1);
        assert.deepEqual(await store!.useQuizQuestion(setId, user.id, later, 5), {
            ok: false,
            reason: "expired",
        });

        // Creating a new set drops the user's sets that can no longer be used.
        await store!.createQuizSet(user.id, new Date("2026-12-08T10:00:00Z"), later);
        assert.deepEqual(await store!.useQuizQuestion(setId, user.id, new Date(0), 5), {
            ok: false,
            reason: "not_found",
        });
    });
});
