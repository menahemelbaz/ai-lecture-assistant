// Error responses share one shape so the extension can map `errorKind` to a
// user-facing message:  { ok: false, errorKind, error }.
// `error` is a short English description; OpenAI's own error text is logged on
// the server and never sent to the client.

import type { FastifyReply } from "fastify";
import type { AiErrorKind } from "./ai.js";

export type ApiErrorKind =
    | "unauthorized"
    | "invalid_request"
    | "too_large"
    | "unsupported_audio"
    | "service_busy"
    | "timeout"
    | "upstream_failed"
    | "not_found"
    | "internal";

export function sendError(
    reply: FastifyReply,
    status: number,
    errorKind: ApiErrorKind,
    error: string
): FastifyReply {
    return reply.code(status).send({ ok: false, errorKind, error });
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
