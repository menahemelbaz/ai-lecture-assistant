// Postgres integration tests. Run only when TEST_DATABASE_URL is set, e.g.:
//   TEST_DATABASE_URL=postgres://localhost/lecture_assistant_test npm test
// The database is wiped (all tables dropped) before the tests: never point it
// at a database with real data.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { runMigrations } from "../src/db/migrate.js";
import { PgUsageStore } from "../src/db/pgStore.js";
import { createPool } from "../src/db/pool.js";

const url = process.env.TEST_DATABASE_URL;

describe("Postgres store", { skip: !url && "TEST_DATABASE_URL is not set" }, () => {
    const pool = url ? createPool({ url, ssl: false, poolMax: 20 }) : null;
    const store = pool ? new PgUsageStore(pool) : null;

    before(async () => {
        await pool!.query(
            "DROP TABLE IF EXISTS deleted_account_usage, sessions, quiz_sets, daily_usage, monthly_spend, users, schema_migrations CASCADE"
        );
    });

    after(async () => {
        await store?.close();
    });

    test("migrations apply cleanly, and a second run applies nothing", async () => {
        const first = await runMigrations(pool!);
        assert.deepEqual(first, [
            "001_initial.sql",
            "002_sessions.sql",
            "003_deleted_account_usage.sql",
            "004_board_frames.sql",
        ]);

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

    const hash = () => createHash("sha256").update(randomBytes(32)).digest();

    test("upsertGoogleUser creates once by google_sub and updates the email", async () => {
        const a = await store!.upsertGoogleUser("google-1", "old@example.com");
        const b = await store!.upsertGoogleUser("google-1", "new@example.com");
        assert.equal(a.id, b.id);
        assert.equal(b.plan, "free");

        const { rows } = await pool!.query("SELECT email FROM users WHERE id = $1", [a.id]);
        assert.equal(rows[0].email, "new@example.com");
    });

    test("session lookup returns the user until the session expires", async () => {
        const user = await store!.upsertGoogleUser("google-session", "s@example.com");
        const tokenHash = hash();
        const now = new Date("2026-12-08T10:00:00Z");
        const expiresAt = new Date("2026-12-09T10:00:00Z");

        await store!.createSession(user.id, tokenHash, expiresAt, now);

        assert.deepEqual(await store!.findSessionUser(tokenHash, now), { id: user.id, plan: "free" });
        assert.equal(await store!.findSessionUser(hash(), now), null);
        assert.equal(
            await store!.findSessionUser(tokenHash, new Date(expiresAt.getTime() - 1)) !== null,
            true
        );
        assert.equal(await store!.findSessionUser(tokenHash, expiresAt), null);

        // Only the 32-byte hash is stored.
        const { rows } = await pool!.query(
            "SELECT octet_length(token_hash) AS len FROM sessions WHERE user_id = $1",
            [user.id]
        );
        assert.deepEqual(rows, [{ len: 32 }]);

        await store!.deleteSession(tokenHash);
        assert.equal(await store!.findSessionUser(tokenHash, now), null);
    });

    test("a new session deletes only the user's expired sessions", async () => {
        const user = await store!.upsertGoogleUser("google-cleanup", "c@example.com");
        const other = await store!.upsertGoogleUser("google-cleanup-other", "o@example.com");
        const t0 = new Date("2026-12-01T00:00:00Z");
        const t1 = new Date("2026-12-02T00:00:00Z");
        const later = new Date("2026-12-31T00:00:00Z");

        await store!.createSession(user.id, hash(), t1, t0); // will be expired
        await store!.createSession(user.id, hash(), later, t0); // still valid
        await store!.createSession(other.id, hash(), t1, t0); // other user's, expired

        await store!.createSession(user.id, hash(), later, new Date("2026-12-10T00:00:00Z"));

        const count = async (id: string) =>
            Number((await pool!.query("SELECT count(*) FROM sessions WHERE user_id = $1", [id])).rows[0].count);
        assert.equal(await count(user.id), 2);
        assert.equal(await count(other.id), 1);
    });

    test("token hashes are unique and must be 32 bytes", async () => {
        const user = await store!.upsertGoogleUser("google-unique", "u@example.com");
        const tokenHash = hash();
        const now = new Date();
        const expires = new Date(now.getTime() + 60_000);

        await store!.createSession(user.id, tokenHash, expires, now);
        await assert.rejects(store!.createSession(user.id, tokenHash, expires, now));
        await assert.rejects(store!.createSession(user.id, Buffer.alloc(16), expires, now));
    });

    test("deleting a user deletes their sessions (cascade)", async () => {
        const user = await store!.upsertGoogleUser("google-cascade", "x@example.com");
        const tokenHash = hash();
        const now = new Date();
        await store!.createSession(user.id, tokenHash, new Date(now.getTime() + 60_000), now);

        await pool!.query("DELETE FROM users WHERE id = $1", [user.id]);

        assert.equal(await store!.findSessionUser(tokenHash, now), null);
        const { rows } = await pool!.query("SELECT count(*) FROM sessions WHERE user_id = $1", [user.id]);
        assert.equal(Number(rows[0].count), 0);
    });

    test("deleteUser removes the user's rows and keeps only today's counters, hashed", async () => {
        const day = "2026-12-12";
        const user = await store!.upsertGoogleUser("google-delete", "d@example.com");
        const now = new Date();
        await store!.createSession(user.id, hash(), new Date(now.getTime() + 60_000), now);
        await store!.reserve(user.id, day, "ai_actions", 3, 15);
        await store!.reserve(user.id, day, "audio_seconds", 12.5, 3600);
        await store!.reserve(user.id, "2026-12-11", "ai_actions", 5, 15);
        await store!.createQuizSet(user.id, now, new Date(0));
        await store!.recordCost(user.id, day, "2026-12-01", 0.25, true);
        const spendBefore = await store!.getFreeTierSpend("2026-12-01");
        // A kept row of a past day, to be cleaned up.
        await pool!.query(
            "INSERT INTO deleted_account_usage (google_sub_hash, day, ai_actions) VALUES ($1, '2026-12-10', 1)",
            [hash()]
        );

        assert.equal(await store!.deleteUser(user.id, day), true);
        assert.equal(await store!.deleteUser(user.id, day), false);

        for (const table of ["users WHERE id", "sessions WHERE user_id", "daily_usage WHERE user_id", "quiz_sets WHERE user_id"]) {
            const { rows } = await pool!.query(`SELECT count(*) FROM ${table} = $1`, [user.id]);
            assert.equal(Number(rows[0].count), 0, table);
        }

        assert.equal(await store!.getFreeTierSpend("2026-12-01"), spendBefore);

        const kept = await pool!.query("SELECT google_sub_hash, day::text, audio_seconds, ai_actions FROM deleted_account_usage");
        assert.equal(kept.rows.length, 1);
        assert.deepEqual(kept.rows[0].google_sub_hash, createHash("sha256").update("google-delete").digest());
        assert.equal(kept.rows[0].day, day);
        assert.equal(Number(kept.rows[0].audio_seconds), 12.5);
        assert.equal(kept.rows[0].ai_actions, 3);
    });

    test("restoreDeletedUsage gives today's counters to the new account once", async () => {
        const day = "2026-12-12";
        const user = await store!.upsertGoogleUser("google-delete", "d@example.com");

        await Promise.all([
            store!.restoreDeletedUsage(user.id, "google-delete", day),
            store!.restoreDeletedUsage(user.id, "google-delete", day),
        ]);

        assert.deepEqual(await store!.getDailyUsage(user.id, day), {
            audioSeconds: 12.5,
            aiActions: 3,
            boardFrames: 0,
        });
        const { rows } = await pool!.query("SELECT count(*) FROM deleted_account_usage");
        assert.equal(Number(rows[0].count), 0);

        // Next day: nothing to restore.
        await store!.reserve(user.id, day, "ai_actions", 1, 15);
        await store!.deleteUser(user.id, day);
        const again = await store!.upsertGoogleUser("google-delete", "d@example.com");
        await store!.restoreDeletedUsage(again.id, "google-delete", "2026-12-13");
        assert.deepEqual(await store!.getDailyUsage(again.id, "2026-12-13"), {
            audioSeconds: 0,
            aiActions: 0,
            boardFrames: 0,
        });
        const left = await pool!.query("SELECT count(*) FROM deleted_account_usage");
        assert.equal(Number(left.rows[0].count), 0);
    });
    test("migration 004: board_frames defaults to 0 and cannot go negative", async () => {
        const user = await store!.findOrCreateUser("board-columns");
        await store!.reserve(user.id, "2026-12-16", "ai_actions", 1, 15);

        const { rows } = await pool!.query(
            "SELECT board_frames FROM daily_usage WHERE user_id = $1 AND day = '2026-12-16'",
            [user.id]
        );
        assert.equal(rows[0].board_frames, 0);

        await assert.rejects(
            pool!.query(
                "UPDATE daily_usage SET board_frames = -1 WHERE user_id = $1",
                [user.id]
            )
        );
        await assert.rejects(
            pool!.query(
                "INSERT INTO deleted_account_usage (google_sub_hash, day, board_frames) VALUES ($1, '2026-12-16', -1)",
                [hash()]
            )
        );
        const kept = await pool!.query(
            "INSERT INTO deleted_account_usage (google_sub_hash, day) VALUES ($1, '2026-12-01') RETURNING board_frames",
            [hash()]
        );
        assert.equal(kept.rows[0].board_frames, 0);
    });

    test("board_frames: parallel reservations stay within the limit; refund", async () => {
        const user = await store!.findOrCreateUser("board-frames");
        const day = "2026-12-16";

        const results = await Promise.all(
            Array.from({ length: 12 }, () => store!.reserve(user.id, day, "board_frames", 1, 10))
        );
        assert.equal(results.filter(Boolean).length, 10);

        await store!.refund(user.id, day, "board_frames", 1);
        assert.deepEqual(await store!.getDailyUsage(user.id, day), {
            audioSeconds: 0,
            aiActions: 0,
            boardFrames: 9,
        });
    });

    test("board_frames are kept on account deletion and restored on the same day", async () => {
        const day = "2026-12-16";
        const user = await store!.upsertGoogleUser("google-board", "b@example.com");
        await store!.reserve(user.id, day, "board_frames", 40, 300);

        assert.equal(await store!.deleteUser(user.id, day), true);
        const kept = await pool!.query(
            "SELECT audio_seconds, ai_actions, board_frames FROM deleted_account_usage WHERE google_sub_hash = $1",
            [createHash("sha256").update("google-board").digest()]
        );
        assert.equal(kept.rows.length, 1);
        assert.equal(kept.rows[0].board_frames, 40);
        assert.equal(kept.rows[0].ai_actions, 0);

        const again = await store!.upsertGoogleUser("google-board", "b@example.com");
        await store!.reserve(again.id, day, "board_frames", 2, 300);
        await store!.restoreDeletedUsage(again.id, "google-board", day);
        assert.deepEqual(await store!.getDailyUsage(again.id, day), {
            audioSeconds: 0,
            aiActions: 0,
            boardFrames: 42,
        });

        // A second deletion the same day keeps the larger count, not the sum.
        await store!.deleteUser(again.id, day);
        const third = await store!.upsertGoogleUser("google-board", "b@example.com");
        await store!.restoreDeletedUsage(third.id, "google-board", day);
        assert.equal((await store!.getDailyUsage(third.id, day)).boardFrames, 42);
    });
});
