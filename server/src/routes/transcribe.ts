// POST /v1/transcribe
// Body: one WAV audio chunk (Content-Type: audio/wav), as produced by the
// extension's offscreen document.
// Response: { ok: true, text, seconds }
//
// Reserves the server-measured audio seconds against the user's daily
// transcription quota before the OpenAI call, and refunds them if it fails.

import type { FastifyInstance } from "fastify";
import { userOf, type RouteDeps } from "./types.js";
import { sendAiError, sendError } from "../errors.js";
import { roundSeconds, transcribeCostUsd } from "../quota.js";
import { parseWav } from "../wav.js";

export async function transcribeRoutes(
    app: FastifyInstance,
    { config, ai, quota }: RouteDeps
): Promise<void> {
    app.post(
        "/v1/transcribe",
        { bodyLimit: config.limits.maxAudioBytes },
        async (request, reply) => {
            const body = request.body;

            if (!Buffer.isBuffer(body) || body.length === 0) {
                return sendError(
                    reply,
                    400,
                    "invalid_request",
                    "Send the audio as the request body with Content-Type: audio/wav."
                );
            }

            const wav = parseWav(body);

            if (!wav.ok) {
                return sendError(reply, 400, "unsupported_audio", wav.error);
            }

            const seconds = wav.info.durationSeconds;

            if (seconds > config.limits.maxAudioSeconds) {
                return sendError(
                    reply,
                    413,
                    "too_large",
                    `Audio chunks may be at most ${config.limits.maxAudioSeconds} seconds long.`
                );
            }

            // Nothing to transcribe: skip the paid call.
            if (seconds < 0.1) {
                return { ok: true, text: "", seconds };
            }

            const user = userOf(request);
            const reservation = await quota.guard(
                user,
                reply,
                "audio_seconds",
                roundSeconds(seconds)
            );

            if (!reservation) {
                return reply;
            }

            const result = await ai.transcription.transcribe(body);

            if (!result.ok) {
                await quota.refund(reservation, request.log);
                request.log.error(
                    { feature: "transcribe", errorKind: result.errorKind, detail: result.error },
                    "ai_error"
                );
                return sendAiError(reply, result.errorKind);
            }

            const costUsd = transcribeCostUsd(seconds, config.prices);
            await quota.recordCost(user, costUsd, request.log, reservation.day);

            request.log.info(
                {
                    feature: "transcribe",
                    user: user.id,
                    model: ai.transcription.model,
                    seconds: Number(seconds.toFixed(2)),
                    chars: result.data.text.length,
                    costUsd,
                },
                "ai_usage"
            );

            return { ok: true, text: result.data.text, seconds };
        }
    );
}
