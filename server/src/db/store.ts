// Data access for users, usage counters and quiz sets. The routes depend only
// on this interface: Postgres in production (pgStore.ts), in memory in route
// tests (memoryStore.ts), the same way AI providers are faked.
//
// Nothing here stores audio, transcripts, prompts or answers: only counters,
// estimated costs and ids.

export type UsageCounter = "audio_seconds" | "ai_actions";

export interface StoredUser {
    id: string;
    plan: string;
}

export interface DailyUsage {
    audioSeconds: number;
    aiActions: number;
}

export type QuizQuestionSlot =
    | { ok: true; questionsUsed: number }
    | { ok: false; reason: "not_found" | "expired" | "exhausted" };

export interface UsageStore {
    // Returns the user for an identity-provider subject, creating it on first
    // sign-in (plan 'free').
    findOrCreateUser(googleSub: string): Promise<StoredUser>;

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
