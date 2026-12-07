// Authentication: the single place that turns a request into a user.
//
// Temporary: one shared bearer token (DEV_AUTH_TOKEN) that maps to one test
// user (users.google_sub = 'dev'). Step 3 replaces only the token check with
// Google token verification and passes the Google `sub` to findOrCreateUser;
// the routes keep reading request.user.

import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PlanName } from "./config.js";
import type { UsageStore } from "./db/store.js";
import { sendError } from "./errors.js";

export interface AuthenticatedUser {
    // users.id (uuid). Never an email or a Google id.
    id: string;
    plan: PlanName;
}

declare module "fastify" {
    interface FastifyRequest {
        user?: AuthenticatedUser;
    }
}

const DEV_GOOGLE_SUB = "dev";

// Hashing first gives equal-length buffers, so the comparison takes the same
// time whatever the token's length or content.
function tokensMatch(given: string, expected: string): boolean {
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b);
}

const KNOWN_PLANS: readonly string[] = ["free"] satisfies PlanName[];

// An unknown plan value in the database falls back to the free plan rather
// than granting anything more.
function toPlan(value: string): PlanName {
    return KNOWN_PLANS.includes(value) ? (value as PlanName) : "free";
}

export function createAuthHook(devAuthToken: string, store: UsageStore) {
    return async function requireAuth(
        request: FastifyRequest,
        reply: FastifyReply
    ): Promise<void> {
        const header = request.headers.authorization ?? "";
        const match = /^Bearer\s+(.+)$/i.exec(header);

        if (!match || !tokensMatch(match[1].trim(), devAuthToken)) {
            return sendError(reply, 401, "unauthorized", "Sign-in required.");
        }

        const user = await store.findOrCreateUser(DEV_GOOGLE_SUB);
        request.user = { id: user.id, plan: toPlan(user.plan) };
    };
}
