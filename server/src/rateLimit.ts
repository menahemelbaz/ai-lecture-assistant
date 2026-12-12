// Request rate limiting: a small in-memory fixed-window counter per key (a
// user id or a client IP). The server runs as a single instance, so memory is
// enough; with several instances each would count on its own, and the limits
// would apply per instance.
//
// This protects the server and database from request floods. The OpenAI bill
// is protected separately by the daily quotas (quota.ts).

import type { FastifyReply } from "fastify";
import { sendError } from "./errors.js";

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface Window {
    startMs: number;
    count: number;
}

export class FixedWindowLimiter {
    private readonly windows = new Map<string, Window>();
    private lastSweepMs = 0;

    constructor(
        private readonly limit: number,
        private readonly windowMs: number
    ) {}

    // Counts one request for `key`. A key's window starts at its first request.
    hit(key: string, nowMs: number): RateLimitResult {
        this.sweep(nowMs);

        let window = this.windows.get(key);

        if (!window || nowMs - window.startMs >= this.windowMs) {
            window = { startMs: nowMs, count: 0 };
            this.windows.set(key, window);
        }

        window.count += 1;

        if (window.count <= this.limit) {
            return { allowed: true };
        }

        return {
            allowed: false,
            retryAfterSeconds: Math.max(1, Math.ceil((window.startMs + this.windowMs - nowMs) / 1000)),
        };
    }

    // Number of keys held (tests).
    get size(): number {
        return this.windows.size;
    }

    // Once per window, drops the keys whose window has ended, so memory stays
    // proportional to the keys seen in the last window.
    private sweep(nowMs: number): void {
        if (nowMs - this.lastSweepMs < this.windowMs) {
            return;
        }

        this.lastSweepMs = nowMs;

        for (const [key, window] of this.windows) {
            if (nowMs - window.startMs >= this.windowMs) {
                this.windows.delete(key);
            }
        }
    }
}

export function sendRateLimited(reply: FastifyReply, retryAfterSeconds: number): FastifyReply {
    reply.header("retry-after", String(retryAfterSeconds));
    return sendError(
        reply,
        429,
        "rate_limited",
        "Too many requests. Please wait a moment and try again.",
        { retryAfterSeconds }
    );
}
