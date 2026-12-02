// Temporary authentication: one shared bearer token (DEV_AUTH_TOKEN) used
// until Google sign-in is added. The check is isolated here so the Google
// version can replace it without touching the routes.

import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { sendError } from "./errors.js";

export interface AuthenticatedUser {
    id: string;
}

declare module "fastify" {
    interface FastifyRequest {
        user?: AuthenticatedUser;
    }
}

// Hashing first gives equal-length buffers, so the comparison takes the same
// time whatever the token's length or content.
function tokensMatch(given: string, expected: string): boolean {
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b);
}

export function createDevAuthHook(devAuthToken: string) {
    return async function requireAuth(
        request: FastifyRequest,
        reply: FastifyReply
    ): Promise<void> {
        const header = request.headers.authorization ?? "";
        const match = /^Bearer\s+(.+)$/i.exec(header);

        if (!match || !tokensMatch(match[1].trim(), devAuthToken)) {
            return sendError(reply, 401, "unauthorized", "Sign-in required.");
        }

        request.user = { id: "dev" };
    };
}
