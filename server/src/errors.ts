// Error responses share one shape so the extension can map `errorKind` to a
// user-facing message:  { ok: false, errorKind, error }.
// `error` is a short English description; OpenAI's own error text is logged on
// the server and never sent to the client.

import type { FastifyReply } from "fastify";
import type { AiErrorKind } from "./ai.js";

export type ApiErrorKind =
    | "unauthorized"
    // POST /v1/auth/google: the Google ID token failed verification (401).
    | "invalid_google_token"
    | "invalid_request"
    | "too_large"
    | "unsupported_audio"
    // POST /v1/board: the image bytes are not the declared JPEG / PNG / WebP (400).
    | "unsupported_image"
    | "service_busy"
    | "timeout"
    | "upstream_failed"
    | "not_found"
    | "internal"
    // Daily quota used up (429). Body adds `quota` ("audio" | "ai_actions" |
    // "board_frames") and `resetsAt`.
    | "quota_exceeded"
    // Monthly free-tier budget spent (429). Body adds `resetsAt`.
    | "free_tier_paused"
    // Too many requests from one user or IP (429). Body adds
    // `retryAfterSeconds`; the Retry-After header carries the same value.
    | "rate_limited"
    // quizSetId unknown, not the user's, expired, or all questions used (409).
    // Body adds `reason`.
    | "quiz_set_invalid";

export function sendError(
    reply: FastifyReply,
    status: number,
    errorKind: ApiErrorKind,
    error: string,
    extra: Record<string, unknown> = {}
): FastifyReply {
    return reply.code(status).send({ ok: false, errorKind, error, ...extra });
}

// Maps a failed OpenAI call to an HTTP response.
export function sendAiError(
    reply: FastifyReply,
    errorKind: AiErrorKind
): FastifyReply {
    switch (errorKind) {
        case "rate_limited":
            return sendError(
                reply,
                503,
                "service_busy",
                "The service is busy right now. Please try again shortly."
            );
        case "timeout":
            return sendError(
                reply,
                504,
                "timeout",
                "The request took too long. Please try again."
            );
        default:
            return sendError(
                reply,
                502,
                "upstream_failed",
                "The AI service failed to answer. Please try again."
            );
    }
}
