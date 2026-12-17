// Builds the Fastify app. Kept separate from index.ts so tests can create an
// app with fake AI providers and an in-memory store and call it in-process
// (app.inject).

import Fastify, {
    type FastifyError,
    type FastifyInstance,
    type FastifyReply,
    type FastifyRequest,
} from "fastify";
import type { AiProviders } from "./ai.js";
import type { ServerConfig } from "./config.js";
import type { UsageStore } from "./db/store.js";
import { createAuthHook } from "./auth.js";
import { sendError } from "./errors.js";
import type { GoogleTokenVerifier } from "./google.js";
import { QuotaService } from "./quota.js";
import { FixedWindowLimiter, sendRateLimited } from "./rateLimit.js";
import { accountRoutes } from "./routes/account.js";
import { boardRoutes } from "./routes/board.js";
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
        // The hosting platform terminates TLS in front of the app. request.ip
        // (the per-IP rate-limit key) is then taken from X-Forwarded-For; see
        // "Rate limiting" in server/README.md about trusting that header.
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

    const { rateLimits } = config;
    const userLimiter = new FixedWindowLimiter(rateLimits.perUser, rateLimits.windowMs);
    const signInLimiter = new FixedWindowLimiter(rateLimits.signInPerIp, rateLimits.windowMs);
    const unauthenticatedLimiter = new FixedWindowLimiter(
        rateLimits.unauthenticatedPerIp,
        rateLimits.windowMs
    );

    // onRequest hook: counts the request under the key; answers 429 when the
    // key is over its limit.
    function limitBy(limiter: FixedWindowLimiter, keyOf: (request: FastifyRequest) => string) {
        return async (request: FastifyRequest, reply: FastifyReply) => {
            const result = limiter.hit(keyOf(request), now().getTime());

            if (!result.allowed) {
                return sendRateLimited(reply, result.retryAfterSeconds);
            }
        };
    }

    const byIp = (request: FastifyRequest) => request.ip;

    // Public endpoints. Not rate-limited: /health is for the platform's health
    // checks, and /v1/config is static (no database, no OpenAI call).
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
    app.register(async (signIn) => {
        signIn.addHook("onRequest", limitBy(signInLimiter, byIp));
        await signIn.register(googleSignInRoutes, deps);
    });

    // Everything else under /v1 requires sign-in. A request that is not
    // signed in counts against its IP; a signed-in one against its user.
    app.register(async (secured) => {
        secured.addHook(
            "onRequest",
            createAuthHook({
                devAuthToken: config.devAuthToken,
                store,
                now,
                rejectUnauthenticated: (request, reply) => {
                    const result = unauthenticatedLimiter.hit(request.ip, now().getTime());

                    return result.allowed
                        ? sendError(reply, 401, "unauthorized", "Sign-in required.")
                        : sendRateLimited(reply, result.retryAfterSeconds);
                },
            })
        );
        // Runs after the auth hook, which has set request.user.
        secured.addHook(
            "onRequest",
            limitBy(userLimiter, (request) => `user:${request.user?.id ?? ""}`)
        );
        await secured.register(logoutRoutes, deps);
        await secured.register(accountRoutes, deps);
        await secured.register(transcribeRoutes, deps);
        await secured.register(chatFeatureRoutes, deps);
        await secured.register(boardRoutes, deps);
        await secured.register(usageRoutes, deps);
    });

    app.addHook("onClose", async () => {
        await store.close();
    });

    return app;
}
