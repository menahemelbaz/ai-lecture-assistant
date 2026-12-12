// POST /v1/auth/google (public)
//   Body: { idToken, nonce }. The extension got idToken from Google's sign-in
//   page (launchWebAuthFlow, response_type=id_token) with the nonce it chose.
//   The token is verified locally (src/google.ts); the user is created or its
//   email updated; usage kept from an account deletion earlier the same day
//   is restored (routes/account.ts); a new session is created.
//   Response: { ok, sessionToken, expiresAt, email }
//   Errors: 401 invalid_google_token, 503 service_busy (Google's keys could
//   not be fetched).
//
// POST /v1/auth/logout (secured)
//   Deletes the current session. A DEV_AUTH_TOKEN request just gets ok.
//   Response: { ok }
//
// Never logged: the ID token, the session token, the email.

import type { FastifyInstance } from "fastify";
import type { ServerConfig } from "../config.js";
import type { UsageStore } from "../db/store.js";
import type { GoogleTokenVerifier } from "../google.js";
import { hashSessionToken, newSessionToken } from "../auth.js";
import { sendError } from "../errors.js";
import { israelDay } from "../time.js";

interface GoogleSignInBody {
    idToken: string;
    nonce: string;
}

export interface AuthRouteDeps {
    config: ServerConfig;
    store: UsageStore;
    googleVerifier: GoogleTokenVerifier;
    now: () => Date;
}

export async function googleSignInRoutes(
    app: FastifyInstance,
    { config, store, googleVerifier, now }: AuthRouteDeps
): Promise<void> {
    const { limits } = config;

    app.post<{ Body: GoogleSignInBody }>(
        "/v1/auth/google",
        {
            bodyLimit: limits.maxAuthBodyBytes,
            schema: {
                body: {
                    type: "object",
                    required: ["idToken", "nonce"],
                    additionalProperties: false,
                    properties: {
                        idToken: {
                            type: "string",
                            maxLength: limits.maxIdTokenChars,
                            pattern: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$",
                        },
                        nonce: {
                            type: "string",
                            minLength: limits.minNonceChars,
                            maxLength: limits.maxNonceChars,
                            pattern: "^[A-Za-z0-9_-]+$",
                        },
                    },
                },
            },
        },
        async (request, reply) => {
            const result = await googleVerifier.verify(request.body.idToken, request.body.nonce);

            if (!result.ok) {
                if (result.unavailable) {
                    request.log.warn({ reason: result.reason }, "google_keys_unavailable");
                    return sendError(
                        reply,
                        503,
                        "service_busy",
                        "Sign-in is temporarily unavailable. Please try again shortly."
                    );
                }

                request.log.info({ reason: result.reason }, "google_token_rejected");
                return sendError(
                    reply,
                    401,
                    "invalid_google_token",
                    "Google sign-in could not be verified. Please sign in again."
                );
            }

            const createdAt = now();
            const user = await store.upsertGoogleUser(result.identity.sub, result.identity.email);
            // A Google account deleted earlier today gets that day's usage back.
            await store.restoreDeletedUsage(user.id, result.identity.sub, israelDay(createdAt));
            const sessionToken = newSessionToken();
            const expiresAt = new Date(createdAt.getTime() + config.auth.sessionTtlMs);

            await store.createSession(user.id, hashSessionToken(sessionToken), expiresAt, createdAt);
            request.log.info({ userId: user.id }, "signed_in");

            return {
                ok: true,
                sessionToken,
                expiresAt: expiresAt.toISOString(),
                email: result.identity.email,
            };
        }
    );
}

export async function logoutRoutes(
    app: FastifyInstance,
    { store }: AuthRouteDeps
): Promise<void> {
    app.post("/v1/auth/logout", { bodyLimit: 1024 }, async (request) => {
        if (request.authMethod?.kind === "session") {
            await store.deleteSession(request.authMethod.tokenHash);
        }

        return { ok: true };
    });
}
