import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { AiProviders } from "../ai.js";
import type { ServerConfig } from "../config.js";
import type { UsageStore } from "../db/store.js";
import type { QuotaService, QuotaUser } from "../quota.js";

export interface RouteDeps {
    config: ServerConfig;
    ai: AiProviders;
    store: UsageStore;
    quota: QuotaService;
}

// OpenAI routes requests with the same prompt_cache_key together, which makes
// cache hits on a shared prompt prefix much more likely. The key is a hash of
// user and feature, so no user id leaves the server. undefined = disabled.
export function promptCacheKey(
    config: ServerConfig,
    userId: string,
    feature: string
): string | undefined {
    if (!config.promptCacheKeyEnabled) {
        return undefined;
    }

    return createHash("sha256").update(`${userId}:${feature}`).digest("hex").slice(0, 32);
}

// Secured routes run after the auth hook, which always sets request.user.
export function userOf(request: FastifyRequest): QuotaUser {
    if (!request.user) {
        throw new Error("Secured route reached without an authenticated user.");
    }

    return request.user;
}
