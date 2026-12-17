// In-memory UsageStore for route tests. Each method runs without awaiting
// between its check and its update, so it is atomic within one process like
// the single SQL statements of the Postgres store.

import { randomUUID } from "node:crypto";
import {
    googleSubHash,
    type DailyUsage,
    type QuizQuestionSlot,
    type StoredUser,
    type UsageCounter,
    type UsageStore,
} from "./store.js";

const COUNTER_FIELD: Record<UsageCounter, keyof DailyUsage> = {
    audio_seconds: "audioSeconds",
    ai_actions: "aiActions",
    board_frames: "boardFrames",
};

interface DailyRow extends DailyUsage {
    estCostUsd: number;
}

interface SessionRow {
    userId: string;
    expiresAt: Date;
}

interface QuizSetRow {
    id: string;
    userId: string;
    createdAt: Date;
    questionsUsed: number;
}

export class MemoryUsageStore implements UsageStore {
    readonly users = new Map<string, StoredUser>(); // by google_sub
    readonly emails = new Map<string, string>(); // by users.id
    readonly sessions = new Map<string, SessionRow>(); // by token hash (hex)
    readonly daily = new Map<string, DailyRow>(); // by `${userId}|${day}`
    readonly monthly = new Map<string, number>(); // by month
    readonly quizSets = new Map<string, QuizSetRow>();
    // Kept same-day usage of deleted accounts, by `${googleSubHash hex}|${day}`.
    readonly deletedUsage = new Map<string, DailyUsage>();

    private dailyRow(userId: string, day: string): DailyRow {
        const key = `${userId}|${day}`;
        let row = this.daily.get(key);

        if (!row) {
            row = { audioSeconds: 0, aiActions: 0, boardFrames: 0, estCostUsd: 0 };
            this.daily.set(key, row);
        }

        return row;
    }

    async findOrCreateUser(googleSub: string): Promise<StoredUser> {
        let user = this.users.get(googleSub);

        if (!user) {
            user = { id: randomUUID(), plan: "free" };
            this.users.set(googleSub, user);
        }

        return user;
    }

    async upsertGoogleUser(googleSub: string, email: string): Promise<StoredUser> {
        const user = await this.findOrCreateUser(googleSub);
        this.emails.set(user.id, email);
        return user;
    }

    async createSession(userId: string, tokenHash: Buffer, expiresAt: Date, now: Date): Promise<void> {
        for (const [hash, session] of this.sessions) {
            if (session.userId === userId && session.expiresAt <= now) {
                this.sessions.delete(hash);
            }
        }

        this.sessions.set(tokenHash.toString("hex"), { userId, expiresAt });
    }

    async findSessionUser(tokenHash: Buffer, now: Date): Promise<StoredUser | null> {
        const session = this.sessions.get(tokenHash.toString("hex"));

        if (!session || session.expiresAt <= now) {
            return null;
        }

        for (const user of this.users.values()) {
            if (user.id === session.userId) {
                return user;
            }
        }

        return null;
    }

    async deleteSession(tokenHash: Buffer): Promise<void> {
        this.sessions.delete(tokenHash.toString("hex"));
    }

    async deleteUser(userId: string, day: string): Promise<boolean> {
        const entry = [...this.users].find(([, user]) => user.id === userId);

        if (!entry) {
            return false;
        }

        const [googleSub] = entry;
        const today = this.daily.get(`${userId}|${day}`);

        if (today && (today.audioSeconds > 0 || today.aiActions > 0 || today.boardFrames > 0)) {
            const key = `${googleSubHash(googleSub).toString("hex")}|${day}`;
            const kept = this.deletedUsage.get(key);
            this.deletedUsage.set(key, {
                audioSeconds: Math.max(kept?.audioSeconds ?? 0, today.audioSeconds),
                aiActions: Math.max(kept?.aiActions ?? 0, today.aiActions),
                boardFrames: Math.max(kept?.boardFrames ?? 0, today.boardFrames),
            });
        }

        this.deleteDeletedUsageBefore(day);

        // What ON DELETE CASCADE does in Postgres.
        this.users.delete(googleSub);
        this.emails.delete(userId);

        for (const [hash, session] of this.sessions) {
            if (session.userId === userId) {
                this.sessions.delete(hash);
            }
        }

        for (const key of this.daily.keys()) {
            if (key.startsWith(`${userId}|`)) {
                this.daily.delete(key);
            }
        }

        for (const [id, set] of this.quizSets) {
            if (set.userId === userId) {
                this.quizSets.delete(id);
            }
        }

        return true;
    }

    async restoreDeletedUsage(userId: string, googleSub: string, day: string): Promise<void> {
        this.deleteDeletedUsageBefore(day);

        const key = `${googleSubHash(googleSub).toString("hex")}|${day}`;
        const kept = this.deletedUsage.get(key);

        if (kept) {
            this.deletedUsage.delete(key);
            const row = this.dailyRow(userId, day);
            row.audioSeconds += kept.audioSeconds;
            row.aiActions += kept.aiActions;
            row.boardFrames += kept.boardFrames;
        }
    }

    private deleteDeletedUsageBefore(day: string): void {
        for (const key of this.deletedUsage.keys()) {
            // YYYY-MM-DD compares correctly as a string.
            if (key.slice(key.indexOf("|") + 1) < day) {
                this.deletedUsage.delete(key);
            }
        }
    }

    async reserve(
        userId: string,
        day: string,
        counter: UsageCounter,
        amount: number,
        limit: number
    ): Promise<boolean> {
        const row = this.dailyRow(userId, day);
        const field = COUNTER_FIELD[counter];

        if (row[field] + amount > limit) {
            return false;
        }

        row[field] += amount;
        return true;
    }

    async refund(userId: string, day: string, counter: UsageCounter, amount: number): Promise<void> {
        const row = this.dailyRow(userId, day);
        const field = COUNTER_FIELD[counter];
        row[field] = Math.max(0, row[field] - amount);
    }

    async getDailyUsage(userId: string, day: string): Promise<DailyUsage> {
        const row = this.daily.get(`${userId}|${day}`);
        return {
            audioSeconds: row?.audioSeconds ?? 0,
            aiActions: row?.aiActions ?? 0,
            boardFrames: row?.boardFrames ?? 0,
        };
    }

    async getFreeTierSpend(month: string): Promise<number> {
        return this.monthly.get(month) ?? 0;
    }

    async recordCost(
        userId: string,
        day: string,
        month: string,
        costUsd: number,
        countsTowardFreeTier: boolean
    ): Promise<void> {
        this.dailyRow(userId, day).estCostUsd += costUsd;

        if (countsTowardFreeTier) {
            this.monthly.set(month, (this.monthly.get(month) ?? 0) + costUsd);
        }
    }

    async createQuizSet(userId: string, now: Date, deleteBefore: Date): Promise<string> {
        for (const [id, set] of this.quizSets) {
            if (set.userId === userId && set.createdAt < deleteBefore) {
                this.quizSets.delete(id);
            }
        }

        const id = randomUUID();
        this.quizSets.set(id, { id, userId, createdAt: now, questionsUsed: 0 });
        return id;
    }

    async useQuizQuestion(
        setId: string,
        userId: string,
        createdAfter: Date,
        maxQuestions: number
    ): Promise<QuizQuestionSlot> {
        const set = this.quizSets.get(setId);

        if (!set || set.userId !== userId) {
            return { ok: false, reason: "not_found" };
        }

        if (set.createdAt <= createdAfter) {
            return { ok: false, reason: "expired" };
        }

        if (set.questionsUsed >= maxQuestions) {
            return { ok: false, reason: "exhausted" };
        }

        set.questionsUsed += 1;
        return { ok: true, questionsUsed: set.questionsUsed };
    }

    async refundQuizQuestion(setId: string, userId: string): Promise<void> {
        const set = this.quizSets.get(setId);

        if (set && set.userId === userId && set.questionsUsed > 0) {
            set.questionsUsed -= 1;
        }
    }

    async close(): Promise<void> {}
}
