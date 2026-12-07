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

// Secured routes run after the auth hook, which always sets request.user.
export function userOf(request: FastifyRequest): QuotaUser {
    if (!request.user) {
        throw new Error("Secured route reached without an authenticated user.");
    }

    return request.user;
}
