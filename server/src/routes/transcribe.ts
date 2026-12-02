// POST /v1/transcribe
// Body: one WAV audio chunk (Content-Type: audio/wav), as produced by the
// extension's offscreen document.
// Response: { ok: true, text, seconds }

import type { FastifyInstance } from "fastify";
import type { RouteDeps } from "./types.js";
import { sendAiError, sendError } from "../errors.js";
import { parseWav } from "../wav.js";

export async function transcribeRoutes(
    app: FastifyInstance,
    { config, ai }: RouteDeps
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

            const result = await ai.transcription.transcribe(body);

            if (!result.ok) {
                request.log.error(
                    { feature: "transcribe", errorKind: result.errorKind, detail: result.error },
                    "ai_error"
                );
                return sendAiError(reply, result.errorKind);
            }

            // Measured duration, logged for cost tracking (and, next step, the
            // per-user transcription quota).
            request.log.info(
                {
                    feature: "transcribe",
                    user: request.user?.id,
                    model: ai.transcription.model,
                    seconds: Number(seconds.toFixed(2)),
                    chars: result.data.text.length,
                },
                "ai_usage"
            );

            return { ok: true, text: result.data.text, seconds };
        }
    );
}
