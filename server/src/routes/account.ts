// DELETE /v1/account (secured)
//   Deletes the signed-in user: the users row, and with it (ON DELETE
//   CASCADE) all sessions, daily usage rows and quiz sets. The free-tier
//   monthly total (monthly_spend) is an aggregate of all users and stays.
//
//   So that deleting and signing in again does not reset the daily quota,
//   today's audio seconds, AI actions and board frames are kept until the Israel day ends,
//   keyed only by the SHA-256 of the Google account subject, and given back
//   when the same Google account signs in again that day (see
//   restoreDeletedUsage in routes/auth.ts).
//
//   Response: { ok: true }
//   Errors: 400 invalid_request for the DEV_AUTH_TOKEN user (its id is cached
//   by the auth hook, so it is not deleted).

import type { FastifyInstance } from "fastify";
import { sendError } from "../errors.js";
import { israelDay } from "../time.js";
import { userOf, type RouteDeps } from "./types.js";

export async function accountRoutes(
    app: FastifyInstance,
    { store, quota }: RouteDeps
): Promise<void> {
    app.delete("/v1/account", { bodyLimit: 1024 }, async (request, reply) => {
        const user = userOf(request);

        if (request.authMethod?.kind !== "session") {
            return sendError(reply, 400, "invalid_request", "The dev account cannot be deleted.");
        }

        await store.deleteUser(user.id, israelDay(quota.now()));
        request.log.info({ userId: user.id }, "account_deleted");

        return { ok: true };
    });
}
