// Postgres implementation of UsageStore. Every check-and-update is a single
// SQL statement, so parallel requests (on one or several instances) can never
// push a counter past its limit.

import type pg from "pg";
import {
    googleSubHash,
    type DailyUsage,
    type QuizQuestionSlot,
    type StoredUser,
    type UsageCounter,
    type UsageStore,
} from "./store.js";

// Column names come only from this fixed map, never from input.
const COUNTER_COLUMN: Record<UsageCounter, string> = {
    audio_seconds: "audio_seconds",
    ai_actions: "ai_actions",
    board_frames: "board_frames",
};

export class PgUsageStore implements UsageStore {
    constructor(private readonly pool: pg.Pool) {}

    async findOrCreateUser(googleSub: string): Promise<StoredUser> {
        // The no-op update makes RETURNING give the existing row on conflict.
        const { rows } = await this.pool.query<StoredUser>(
            `INSERT INTO users (google_sub) VALUES ($1)
             ON CONFLICT (google_sub) DO UPDATE SET google_sub = EXCLUDED.google_sub
             RETURNING id, plan`,
            [googleSub]
        );
        return rows[0];
    }

    async upsertGoogleUser(googleSub: string, email: string): Promise<StoredUser> {
        const { rows } = await this.pool.query<StoredUser>(
            `INSERT INTO users (google_sub, email) VALUES ($1, $2)
             ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email
             RETURNING id, plan`,
            [googleSub, email]
        );
        return rows[0];
    }

    async createSession(userId: string, tokenHash: Buffer, expiresAt: Date, now: Date): Promise<void> {
        await this.pool.query(
            `WITH expired AS (
                DELETE FROM sessions WHERE user_id = $1 AND expires_at <= $4
             )
             INSERT INTO sessions (user_id, token_hash, created_at, expires_at)
             VALUES ($1, $2, $4, $3)`,
            [userId, tokenHash, expiresAt, now]
        );
    }

    async findSessionUser(tokenHash: Buffer, now: Date): Promise<StoredUser | null> {
        const { rows } = await this.pool.query<StoredUser>(
            `SELECT u.id, u.plan
             FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND s.expires_at > $2`,
            [tokenHash, now]
        );
        return rows[0] ?? null;
    }

    async deleteSession(tokenHash: Buffer): Promise<void> {
        await this.pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
    }

    async deleteUser(userId: string, day: string): Promise<boolean> {
        const client = await this.pool.connect();

        try {
            await client.query("BEGIN");

            // Locking the user row also blocks new daily_usage rows for it
            // (their foreign-key check) until the deletion commits.
            const user = await client.query<{ google_sub: string }>(
                "SELECT google_sub FROM users WHERE id = $1 FOR UPDATE",
                [userId]
            );

            if (!user.rows[0]) {
                await client.query("ROLLBACK");
                return false;
            }

            const usage = await client.query<{
                audio_seconds: string;
                ai_actions: number;
                board_frames: number;
            }>(
                `SELECT audio_seconds, ai_actions, board_frames FROM daily_usage
                 WHERE user_id = $1 AND day = $2 FOR UPDATE`,
                [userId, day]
            );
            const today = usage.rows[0];

            if (
                today &&
                (Number(today.audio_seconds) > 0 || today.ai_actions > 0 || today.board_frames > 0)
            ) {
                // A second deletion the same day: the new account's usage
                // already includes what was restored from the first one.
                await client.query(
                    `INSERT INTO deleted_account_usage
                        (google_sub_hash, day, audio_seconds, ai_actions, board_frames)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (google_sub_hash, day) DO UPDATE SET
                        audio_seconds = GREATEST(deleted_account_usage.audio_seconds, EXCLUDED.audio_seconds),
                        ai_actions = GREATEST(deleted_account_usage.ai_actions, EXCLUDED.ai_actions),
                        board_frames = GREATEST(deleted_account_usage.board_frames, EXCLUDED.board_frames)`,
                    [
                        googleSubHash(user.rows[0].google_sub),
                        day,
                        today.audio_seconds,
                        today.ai_actions,
                        today.board_frames,
                    ]
                );
            }

            await client.query("DELETE FROM deleted_account_usage WHERE day < $1", [day]);
            await client.query("DELETE FROM users WHERE id = $1", [userId]);
            await client.query("COMMIT");
            return true;
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    async restoreDeletedUsage(userId: string, googleSub: string, day: string): Promise<void> {
        // DELETE ... RETURNING hands the kept row to exactly one sign-in.
        await this.pool.query(
            `WITH old AS (
                DELETE FROM deleted_account_usage WHERE day < $3::date
             ), kept AS (
                DELETE FROM deleted_account_usage WHERE google_sub_hash = $2 AND day = $3::date
                RETURNING audio_seconds, ai_actions, board_frames
             )
             INSERT INTO daily_usage (user_id, day, audio_seconds, ai_actions, board_frames)
             SELECT $1::uuid, $3::date, audio_seconds, ai_actions, board_frames FROM kept
             ON CONFLICT (user_id, day) DO UPDATE SET
                audio_seconds = daily_usage.audio_seconds + EXCLUDED.audio_seconds,
                ai_actions = daily_usage.ai_actions + EXCLUDED.ai_actions,
                board_frames = daily_usage.board_frames + EXCLUDED.board_frames`,
            [userId, googleSubHash(googleSub), day]
        );
    }

    async reserve(
        userId: string,
        day: string,
        counter: UsageCounter,
        amount: number,
        limit: number
    ): Promise<boolean> {
        const column = COUNTER_COLUMN[counter];

        // First request of the day: insert only if the amount alone fits.
        // Later requests: ON CONFLICT locks the row and re-checks the WHERE
        // against its latest value, so concurrent reservations serialize.
        const { rowCount } = await this.pool.query(
            `INSERT INTO daily_usage (user_id, day, ${column})
             SELECT $1::uuid, $2::date, $3::numeric WHERE $3::numeric <= $4::numeric
             ON CONFLICT (user_id, day) DO UPDATE
                SET ${column} = daily_usage.${column} + EXCLUDED.${column}
                WHERE daily_usage.${column} + EXCLUDED.${column} <= $4::numeric
             RETURNING ${column}`,
            [userId, day, amount, limit]
        );

        return rowCount === 1;
    }

    async refund(userId: string, day: string, counter: UsageCounter, amount: number): Promise<void> {
        const column = COUNTER_COLUMN[counter];

        await this.pool.query(
            `UPDATE daily_usage SET ${column} = GREATEST(${column} - $3, 0)
             WHERE user_id = $1 AND day = $2`,
            [userId, day, amount]
        );
    }

    async getDailyUsage(userId: string, day: string): Promise<DailyUsage> {
        const { rows } = await this.pool.query<{
            audio_seconds: string;
            ai_actions: number;
            board_frames: number;
        }>(
            `SELECT audio_seconds, ai_actions, board_frames FROM daily_usage
             WHERE user_id = $1 AND day = $2`,
            [userId, day]
        );

        return {
            audioSeconds: rows[0] ? Number(rows[0].audio_seconds) : 0,
            aiActions: rows[0]?.ai_actions ?? 0,
            boardFrames: rows[0]?.board_frames ?? 0,
        };
    }

    async getFreeTierSpend(month: string): Promise<number> {
        const { rows } = await this.pool.query<{ free_tier_cost_usd: string }>(
            "SELECT free_tier_cost_usd FROM monthly_spend WHERE month = $1",
            [month]
        );
        return rows[0] ? Number(rows[0].free_tier_cost_usd) : 0;
    }

    async recordCost(
        userId: string,
        day: string,
        month: string,
        costUsd: number,
        countsTowardFreeTier: boolean
    ): Promise<void> {
        const client = await this.pool.connect();

        try {
            await client.query("BEGIN");
            await client.query(
                `INSERT INTO daily_usage (user_id, day, est_cost_usd) VALUES ($1, $2, $3)
                 ON CONFLICT (user_id, day) DO UPDATE
                    SET est_cost_usd = daily_usage.est_cost_usd + EXCLUDED.est_cost_usd`,
                [userId, day, costUsd]
            );

            if (countsTowardFreeTier) {
                await client.query(
                    `INSERT INTO monthly_spend (month, free_tier_cost_usd) VALUES ($1, $2)
                     ON CONFLICT (month) DO UPDATE
                        SET free_tier_cost_usd = monthly_spend.free_tier_cost_usd + EXCLUDED.free_tier_cost_usd`,
                    [month, costUsd]
                );
            }

            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    async createQuizSet(userId: string, now: Date, deleteBefore: Date): Promise<string> {
        await this.pool.query("DELETE FROM quiz_sets WHERE user_id = $1 AND created_at < $2", [
            userId,
            deleteBefore,
        ]);

        const { rows } = await this.pool.query<{ id: string }>(
            "INSERT INTO quiz_sets (user_id, created_at) VALUES ($1, $2) RETURNING id",
            [userId, now]
        );
        return rows[0].id;
    }

    async useQuizQuestion(
        setId: string,
        userId: string,
        createdAfter: Date,
        maxQuestions: number
    ): Promise<QuizQuestionSlot> {
        const { rows } = await this.pool.query<{ questions_used: number }>(
            `UPDATE quiz_sets SET questions_used = questions_used + 1
             WHERE id = $1 AND user_id = $2 AND created_at > $3 AND questions_used < $4
             RETURNING questions_used`,
            [setId, userId, createdAfter, maxQuestions]
        );

        if (rows[0]) {
            return { ok: true, questionsUsed: rows[0].questions_used };
        }

        // Only to tell the client why; the decision above was already atomic.
        const check = await this.pool.query<{ created_at: Date }>(
            "SELECT created_at FROM quiz_sets WHERE id = $1 AND user_id = $2",
            [setId, userId]
        );

        if (!check.rows[0]) {
            return { ok: false, reason: "not_found" };
        }

        return {
            ok: false,
            reason: check.rows[0].created_at <= createdAfter ? "expired" : "exhausted",
        };
    }

    async refundQuizQuestion(setId: string, userId: string): Promise<void> {
        await this.pool.query(
            `UPDATE quiz_sets SET questions_used = questions_used - 1
             WHERE id = $1 AND user_id = $2 AND questions_used > 0`,
            [setId, userId]
        );
    }

    async close(): Promise<void> {
        await this.pool.end();
    }
}
