// GET /v1/usage
// Today's usage and limits for the signed-in user, when they reset, and
// whether the free tier is paused. No cost numbers are sent to the client.
//
// Response: { ok, plan, day, resetsAt,
//             audio: { usedSeconds, limitSeconds },
//             aiActions: { used, limit },
//             boardFrames: { used, limit },
//             freeTierPaused, freeTierResetsAt? }

import type { FastifyInstance } from "fastify";
import { userOf, type RouteDeps } from "./types.js";

export async function usageRoutes(app: FastifyInstance, { quota }: RouteDeps): Promise<void> {
    app.get("/v1/usage", async (request) => ({
        ok: true,
        ...(await quota.summary(userOf(request))),
    }));
}
