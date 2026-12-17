// Data access for users, usage counters and quiz sets. The routes depend only
// on this interface: Postgres in production (pgStore.ts), in memory in route
// tests (memoryStore.ts), the same way AI providers are faked.
//
// Nothing here stores audio, transcripts, prompts or answers: only counters,
// estimated costs and ids.

import { createHash } from "node:crypto";

// Key of a deleted account's same-day usage (deleted_account_usage): the
// SHA-256 of the Google subject, so the row holds no email or users.id.
export function googleSubHash(googleSub: string): Buffer {
    return createHash("sha256").update(googleSub).digest();
}

export type UsageCounter = "audio_seconds" | "ai_actions" | "board_frames";

export interface StoredUser {
    id: string;
    plan: string;
}

export interface DailyUsage {
    audioSeconds: number;
    aiActions: number;
    boardFrames: number;
}

export type QuizQuestionSlot =
    | { ok: true; questionsUsed: number }
    | { ok: false; reason: "not_found" | "expired" | "exhausted" };

export interface UsageStore {
    // Returns the user for an identity-provider subject, creating it on first
    // use (plan 'free'). Used for the 'dev' user of DEV_AUTH_TOKEN.
    findOrCreateUser(googleSub: string): Promise<StoredUser>;

    // Google sign-in: creates the user on first sign-in, otherwise updates
    // the email (it can change on Google's side). The google_sub is the key.
    upsertGoogleUser(googleSub: string, email: string): Promise<StoredUser>;

    // Stores a new session (only the token's SHA-256) and deletes the user's
    // sessions that expired at or before `now`.
    createSession(userId: string, tokenHash: Buffer, expiresAt: Date, now: Date): Promise<void>;

    // The user of a session that is still valid at `now`, or null. One read,
    // no write: runs on every authenticated request.
    findSessionUser(tokenHash: Buffer, now: Date): Promise<StoredUser | null>;

    deleteSession(tokenHash: Buffer): Promise<void>;

    // Deletes the user; sessions, daily usage and quiz sets go with it
    // (ON DELETE CASCADE). Today's audio seconds, AI actions and board frames are kept under
    // googleSubHash(google_sub) for `day`, so signing in again the same day
    // does not reset the quota. Rows of days before `day` are removed. Returns
    // false if the user no longer exists.
    deleteUser(userId: string, day: string): Promise<boolean>;

    // At sign-in: moves the account's kept usage of `day` (if any) back into
    // the user's daily usage, and removes rows of days before `day`.
    restoreDeletedUsage(userId: string, googleSub: string, day: string): Promise<void>;

    // Adds `amount` to today's counter only if the result stays within
    // `limit`, atomically. Returns false (and changes nothing) otherwise.
    reserve(
        userId: string,
        day: string,
        counter: UsageCounter,
        amount: number,
        limit: number
    ): Promise<boolean>;

    // Gives back a reservation (never below zero).
    refund(userId: string, day: string, counter: UsageCounter, amount: number): Promise<void>;

    getDailyUsage(userId: string, day: string): Promise<DailyUsage>;

    getFreeTierSpend(month: string): Promise<number>;

    // Adds an estimated cost to the user's day and, for free-plan users, to the
    // month's free-tier total, in one transaction.
    recordCost(
        userId: string,
        day: string,
        month: string,
        costUsd: number,
        countsTowardFreeTier: boolean
    ): Promise<void>;

    // Creates a quiz set owned by the user (and drops the user's sets older
    // than `deleteBefore`, which can no longer be used).
    createQuizSet(userId: string, now: Date, deleteBefore: Date): Promise<string>;

    // Takes one question slot of a set atomically: only if the set belongs to
    // the user, was created after `createdAfter`, and has fewer than
    // `maxQuestions` questions used.
    useQuizQuestion(
        setId: string,
        userId: string,
        createdAfter: Date,
        maxQuestions: number
    ): Promise<QuizQuestionSlot>;

    refundQuizQuestion(setId: string, userId: string): Promise<void>;

    close(): Promise<void>;
}
