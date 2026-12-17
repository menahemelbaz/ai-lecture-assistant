// Daily quotas, the monthly free-tier ceiling, and cost estimates.
//
// Flow for every paid call (see routes):
//   1. checkFreeTier: a free-plan user is refused (free_tier_paused) when the
//      month's estimated free-tier spend has reached the budget.
//   2. reserve: one atomic SQL statement adds the request's amount to today's
//      counter only if it stays within the plan's limit (quota_exceeded).
//   3. OpenAI call. On failure, refund the reservation.
//   4. recordCost: the estimated cost is added to the user's day and to the
//      month's free-tier total.
//
// The ceiling is checked before the call but the cost is only known after it,
// so requests already in flight when the budget is reached can overshoot it
// by their own cost (a few cents at most). That is accepted: the OpenAI
// project's own budget alert is the second safety net.

import type { FastifyBaseLogger, FastifyReply } from "fastify";
import type { ChatUsage } from "./ai.js";
import type { PlanLimits, PlanName, Prices, ServerConfig } from "./config.js";
import type { UsageCounter, UsageStore } from "./db/store.js";
import { sendError } from "./errors.js";
import { israelDay, israelMonth, nextIsraelMidnight, nextIsraelMonthStart } from "./time.js";

export interface QuotaUser {
    id: string;
    plan: PlanName;
}

export interface Reservation {
    userId: string;
    day: string;
    counter: UsageCounter;
    amount: number;
}

// Estimated OpenAI cost of one chat call. Cached input is billed at the cached
// rate; completion tokens already include the reasoning tokens.
export function chatCostUsd(usage: ChatUsage | null, prices: Prices): number {
    if (!usage) {
        return 0;
    }

    const cached = Math.min(usage.cachedPromptTokens, usage.promptTokens);
    const uncached = usage.promptTokens - cached;

    return (
        (uncached * prices.chatInputPerMillion +
            cached * prices.chatCachedInputPerMillion +
            usage.completionTokens * prices.chatOutputPerMillion) /
        1_000_000
    );
}

// gpt-transcribe is billed per second (verified in step 1b).
export function transcribeCostUsd(seconds: number, prices: Prices): number {
    return (seconds / 60) * prices.transcribePerMinute;
}

// Audio seconds are stored with 3 decimals; reserve and refund the same value.
export function roundSeconds(seconds: number): number {
    return Math.round(seconds * 1000) / 1000;
}

export class QuotaService {
    constructor(
        private readonly store: UsageStore,
        private readonly config: ServerConfig,
        readonly now: () => Date
    ) {}

    limitsFor(user: QuotaUser): PlanLimits {
        return this.config.plans[user.plan];
    }

    // Returns the reset time when the free tier is paused for this user.
    async freeTierPausedUntil(user: QuotaUser): Promise<Date | null> {
        if (!this.limitsFor(user).countsTowardFreeTierBudget) {
            return null;
        }

        const now = this.now();
        const spent = await this.store.getFreeTierSpend(israelMonth(now));

        return spent >= this.config.freeTierMonthlyBudgetUsd ? nextIsraelMonthStart(now) : null;
    }

    async reserve(
        user: QuotaUser,
        counter: UsageCounter,
        amount: number
    ): Promise<{ ok: true; reservation: Reservation } | { ok: false; resetsAt: Date }> {
        const now = this.now();
        const day = israelDay(now);
        const limits = this.limitsFor(user);
        const limit = dailyLimit(limits, counter);

        const reserved = await this.store.reserve(user.id, day, counter, amount, limit);

        return reserved
            ? { ok: true, reservation: { userId: user.id, day, counter, amount } }
            : { ok: false, resetsAt: nextIsraelMidnight(now) };
    }

    // Never throws: a failed refund is logged, the user just loses that amount.
    async refund(reservation: Reservation, log: FastifyBaseLogger): Promise<void> {
        try {
            await this.store.refund(
                reservation.userId,
                reservation.day,
                reservation.counter,
                reservation.amount
            );
        } catch (err) {
            log.error({ err, counter: reservation.counter }, "usage_refund_failed");
        }
    }

    // Never throws: the OpenAI call already succeeded, so the user still gets
    // the result; a failed write is logged with the cost it missed.
    async recordCost(
        user: QuotaUser,
        costUsd: number,
        log: FastifyBaseLogger,
        day?: string
    ): Promise<void> {
        const now = this.now();

        try {
            await this.store.recordCost(
                user.id,
                day ?? israelDay(now),
                israelMonth(now),
                costUsd,
                this.limitsFor(user).countsTowardFreeTierBudget
            );
        } catch (err) {
            log.error({ err, costUsd }, "usage_record_failed");
        }
    }

    // Steps 1 and 2 of the flow above. Sends the error response and returns
    // null when the call must not go ahead.
    async guard(
        user: QuotaUser,
        reply: FastifyReply,
        counter: UsageCounter,
        amount: number
    ): Promise<Reservation | null> {
        if (!(await this.checkFreeTier(user, reply))) {
            return null;
        }

        const result = await this.reserve(user, counter, amount);

        if (!result.ok) {
            sendQuotaExceeded(reply, counter, result.resetsAt);
            return null;
        }

        return result.reservation;
    }

    // Step 1 alone (quiz questions use a quiz-set slot instead of a counter).
    async checkFreeTier(user: QuotaUser, reply: FastifyReply): Promise<boolean> {
        const pausedUntil = await this.freeTierPausedUntil(user);

        if (pausedUntil) {
            sendError(
                reply,
                429,
                "free_tier_paused",
                "The free tier is paused until the start of next month.",
                { resetsAt: pausedUntil.toISOString() }
            );
            return false;
        }

        return true;
    }

    async summary(user: QuotaUser) {
        const now = this.now();
        const limits = this.limitsFor(user);
        const used = await this.store.getDailyUsage(user.id, israelDay(now));
        const pausedUntil = await this.freeTierPausedUntil(user);

        return {
            plan: user.plan,
            day: israelDay(now),
            resetsAt: nextIsraelMidnight(now).toISOString(),
            audio: {
                usedSeconds: used.audioSeconds,
                limitSeconds: limits.dailyAudioSeconds,
            },
            aiActions: {
                used: used.aiActions,
                limit: limits.dailyAiActions,
            },
            boardFrames: {
                used: used.boardFrames,
                limit: limits.dailyBoardFrames,
            },
            freeTierPaused: pausedUntil !== null,
            ...(pausedUntil ? { freeTierResetsAt: pausedUntil.toISOString() } : {}),
        };
    }
}

function dailyLimit(limits: PlanLimits, counter: UsageCounter): number {
    switch (counter) {
        case "audio_seconds":
            return limits.dailyAudioSeconds;
        case "ai_actions":
            return limits.dailyAiActions;
        case "board_frames":
            return limits.dailyBoardFrames;
    }
}

// `quota` in the quota_exceeded body, and the message, per counter.
const QUOTA_EXCEEDED: Record<UsageCounter, { quota: string; message: string }> = {
    audio_seconds: {
        quota: "audio",
        message: "Today's transcription minutes are used up. They reset at midnight Israel time.",
    },
    ai_actions: {
        quota: "ai_actions",
        message: "Today's AI actions are used up. They reset at midnight Israel time.",
    },
    board_frames: {
        quota: "board_frames",
        message: "Today's board captures are used up. They reset at midnight Israel time.",
    },
};

export function sendQuotaExceeded(
    reply: FastifyReply,
    counter: UsageCounter,
    resetsAt: Date
): FastifyReply {
    const { quota, message } = QUOTA_EXCEEDED[counter];

    return sendError(reply, 429, "quota_exceeded", message, {
        quota,
        resetsAt: resetsAt.toISOString(),
    });
}
