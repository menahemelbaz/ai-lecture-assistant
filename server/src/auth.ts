// Authentication: the single place that turns a request into a user.
//
// "Authorization: Bearer <token>" is resolved in this order:
//   1. A session token (issued by POST /v1/auth/google): one SELECT finds the
//      unexpired session by the token's SHA-256 and joins its user. No write
//      per request.
//   2. DEV_AUTH_TOKEN, only when configured: the shared test token maps to
//      the 'dev' user (smoke tests). Unset = disabled.
// Anything else is 401 unauthorized (or 429 rate_limited, see app.ts).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PlanName } from "./config.js";
import type { StoredUser, UsageStore } from "./db/store.js";
import { sendError } from "./errors.js";

export interface AuthenticatedUser {
    // users.id (uuid). Never an email or a Google id.
    id: string;
    plan: PlanName;
}

// How the request was authenticated; logout needs the session's hash.
export type AuthMethod = { kind: "session"; tokenHash: Buffer } | { kind: "dev" };

declare module "fastify" {
    interface FastifyRequest {
        user?: AuthenticatedUser;
        authMethod?: AuthMethod;
    }
}

const DEV_GOOGLE_SUB = "dev";

// Session tokens: 32 random bytes, base64url without padding (43 chars).
const SESSION_TOKEN_BYTES = 32;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newSessionToken(): string {
    return randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
}

// Only this hash is stored. The token is already 256 random bits, so a plain
// SHA-256 (no salt, no slow hash) is enough.
export function hashSessionToken(token: string): Buffer {
    return createHash("sha256").update(token).digest();
}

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

export function toAuthenticatedUser(user: StoredUser): AuthenticatedUser {
    return { id: user.id, plan: toPlan(user.plan) };
}

export function createAuthHook(options: {
    devAuthToken: string | null;
    store: UsageStore;
    now: () => Date;
    // Answers a request that is not signed in (default: 401). app.ts adds the
    // per-IP rate limit here, so failed attempts are counted and signed-in
    // users behind the same IP are not limited by them.
    rejectUnauthenticated?: (request: FastifyRequest, reply: FastifyReply) => FastifyReply;
}) {
    const {
        devAuthToken,
        store,
        now,
        rejectUnauthenticated = (_request, reply) =>
            sendError(reply, 401, "unauthorized", "Sign-in required."),
    } = options;
    // The dev user is looked up once, not on every request.
    let devUser: Promise<StoredUser> | null = null;

    return async function requireAuth(
        request: FastifyRequest,
        reply: FastifyReply
    ): Promise<void> {
        const header = request.headers.authorization ?? "";
        const match = /^Bearer\s+(\S+)\s*$/i.exec(header);

        if (!match) {
            return rejectUnauthenticated(request, reply);
        }

        const token = match[1];

        if (SESSION_TOKEN_PATTERN.test(token)) {
            const tokenHash = hashSessionToken(token);
            const user = await store.findSessionUser(tokenHash, now());

            if (user) {
                request.user = toAuthenticatedUser(user);
                request.authMethod = { kind: "session", tokenHash };
                return;
            }
        }

        if (devAuthToken !== null && tokensMatch(token, devAuthToken)) {
            devUser ??= store.findOrCreateUser(DEV_GOOGLE_SUB);

            try {
                request.user = toAuthenticatedUser(await devUser);
            } catch (err) {
                devUser = null;
                throw err;
            }

            request.authMethod = { kind: "dev" };
            return;
        }

        return rejectUnauthenticated(request, reply);
    };
}
