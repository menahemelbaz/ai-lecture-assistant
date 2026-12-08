// Builds the Fastify app. Kept separate from index.ts so tests can create an
// app with fake AI providers and an in-memory store and call it in-process
// (app.inject).

import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import type { AiProviders } from "./ai.js";
import type { ServerConfig } from "./config.js";
import type { UsageStore } from "./db/store.js";
import { createAuthHook } from "./auth.js";
import { sendError } from "./errors.js";
import type { GoogleTokenVerifier } from "./google.js";
import { QuotaService } from "./quota.js";
import { googleSignInRoutes, logoutRoutes } from "./routes/auth.js";
import { chatFeatureRoutes } from "./routes/chatFeatures.js";
import { transcribeRoutes } from "./routes/transcribe.js";
import { usageRoutes } from "./routes/usage.js";

export interface BuildAppOptions {
    config: ServerConfig;
    ai: AiProviders;
    store: UsageStore;
    // Google ID-token verification; tests pass one backed by a local key.
    googleVerifier: GoogleTokenVerifier;
    logger?: boolean;
    // Clock for quota days and quiz-set ages; tests pass a fixed one.
    now?: () => Date;
}

export function buildApp({
    config,
    ai,
    store,
    googleVerifier,
    logger = true,
    now = () => new Date(),
}: BuildAppOptions): FastifyInstance {
    const app = Fastify({
        // Request logs carry method, URL and status only: never headers or
        // bodies, so tokens and transcripts stay out of the logs.
        logger: logger ? { level: "info" } : false,
        bodyLimit: config.limits.maxJsonBodyBytes,
        // The hosting platform terminates TLS in front of the app.
        trustProxy: true,
        // Reject unknown body fields instead of silently dropping them, so a
        // client can't believe it chose a model or prompt.
        ajv: { customOptions: { removeAdditional: false } },
    });

    // Audio chunks arrive as a raw WAV body (no multipart needed).
    app.addContentTypeParser(
        "audio/wav",
        { parseAs: "buffer" },
        (_request, body, done) => done(null, body)
    );

    app.setErrorHandler((error: FastifyError, request, reply) => {
        if (error.validation) {
            // A field over its size limit gets its own kind, so the extension
            // can tell the user the lecture is too long rather than "bad request".
            const tooLarge = error.validation.some(
                (v) => v.keyword === "maxLength" || v.keyword === "maxItems"
            );

            return tooLarge
                ? sendError(reply, 413, "too_large", "The request is larger than allowed.")
                : sendError(reply, 400, "invalid_request", error.message);
        }

        if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
            return sendError(reply, 413, "too_large", "The request is larger than allowed.");
        }

        if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
            return sendError(reply, error.statusCode, "invalid_request", error.message);
        }

        request.log.error({ err: error }, "unhandled_error");
        return sendError(reply, 500, "internal", "Internal server error.");
    });

    app.setNotFoundHandler((_request, reply) =>
        sendError(reply, 404, "not_found", "Not found.")
    );

    // Public endpoints.
    app.get("/health", async () => ({ ok: true }));

    // Limits the extension needs to know in advance (e.g. to send only the
    // most recent part of a lecture longer than the transcript limit).
    app.get("/v1/config", async () => ({
        ok: true,
        limits: {
            maxTranscriptChars: config.limits.maxTranscriptChars,
            maxQuestionChars: config.limits.maxQuestionChars,
            maxAudioSeconds: config.limits.maxAudioSeconds,
        },
    }));

    const quota = new QuotaService(store, config, now);
    const deps = { config, ai, store, quota, googleVerifier, now };

    // Sign-in is public: it is how a client gets a session token.
    app.register(googleSignInRoutes, deps);

    // Everything else under /v1 requires sign-in.
    app.register(async (secured) => {
        secured.addHook(
            "onRequest",
            createAuthHook({ devAuthToken: config.devAuthToken, store, now })
        );
        await secured.register(logoutRoutes, deps);
        await secured.register(transcribeRoutes, deps);
        await secured.register(chatFeatureRoutes, deps);
        await secured.register(usageRoutes, deps);
    });

    app.addHook("onClose", async () => {
        await store.close();
    });

    return app;
}
