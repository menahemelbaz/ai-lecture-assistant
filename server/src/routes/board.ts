// POST /v1/board[?detail=low|high|auto]   (2.1.0 board capture, phase A)
//   Body: { image: <base64>, mimeType: "image/jpeg" | "image/png" | "image/webp",
//           previousText?: string }
//   Reads the slide / whiteboard / tablet content of one lecture video frame
//   with the chat model. With previousText, only content new relative to it
//   is returned.
//   Response: { ok: true, hasContent, kind: "slide" | "whiteboard" | "tablet" | "other", text }
//   A request with the dev token (local tests only) also gets
//   `debug: { model, detail, usage, costUsd, latencyMs }` for scripts/board-test.mjs.
//
// Quota: one board frame (a separate daily counter, not an AI action),
// reserved before the call and refunded when it fails or the model's output
// is malformed. The estimated cost counts toward the day and the free-tier
// month like every other call.
//
// Errors: 400 invalid_request (missing / unknown fields, not base64),
// 400 unsupported_image (bytes are not the declared type), 413 too_large
// (image over the limit, previousText too long), plus the usual quota, rate
// and upstream errors.
//
// Never stored or logged: the image and the text read from it. The log line
// has sizes, kind, token usage, cost and latency only.

import type { FastifyInstance } from "fastify";
import type { ImageDetail } from "../ai.js";
import { sendAiError, sendError } from "../errors.js";
import { base64Length, BOARD_IMAGE_TYPES, detectImageType, type BoardImageType } from "../image.js";
import { buildBoardMessages } from "../prompts.js";
import { chatCostUsd } from "../quota.js";
import { promptCacheKey, userOf, type RouteDeps } from "./types.js";

export const BOARD_KINDS = ["slide", "whiteboard", "tablet", "other"] as const;

export type BoardKind = (typeof BOARD_KINDS)[number];

const IMAGE_DETAILS = ["low", "high", "auto"] as const;

interface BoardBody {
    image: string;
    mimeType: BoardImageType;
    previousText?: string;
}

export interface BoardResult {
    hasContent: boolean;
    kind: BoardKind;
    text: string;
}

// Checks and normalizes the model's JSON. null = malformed.
// An unknown kind becomes "other"; "has content" with an empty text is no
// content, and no content always has an empty text.
export function parseBoardResult(raw: string): BoardResult | null {
    let parsed: unknown;

    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
    }

    const candidate = parsed as { hasContent?: unknown; kind?: unknown; text?: unknown };

    if (typeof candidate.hasContent !== "boolean") {
        return null;
    }

    if (candidate.text !== undefined && typeof candidate.text !== "string") {
        return null;
    }

    const kind = (BOARD_KINDS as readonly unknown[]).includes(candidate.kind)
        ? (candidate.kind as BoardKind)
        : "other";
    const text = typeof candidate.text === "string" ? candidate.text.trim() : "";

    if (candidate.hasContent && !text) {
        return { hasContent: false, kind, text: "" };
    }

    return { hasContent: candidate.hasContent, kind, text: candidate.hasContent ? text : "" };
}

export async function boardRoutes(
    app: FastifyInstance,
    { config, ai, quota }: RouteDeps
): Promise<void> {
    const { limits } = config;
    const maxImageChars = base64Length(limits.maxBoardImageBytes);

    app.post<{ Body: BoardBody; Querystring: { detail?: ImageDetail } }>(
        "/v1/board",
        {
            // Base64 image + previousText (up to 4 UTF-8 bytes per character,
            // 6 if JSON-escaped) + JSON framing.
            bodyLimit: maxImageChars + limits.maxBoardPreviousTextChars * 6 + 4096,
            schema: {
                querystring: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        detail: { type: "string", enum: [...IMAGE_DETAILS] },
                    },
                },
                body: {
                    type: "object",
                    required: ["image", "mimeType"],
                    additionalProperties: false,
                    properties: {
                        image: {
                            type: "string",
                            minLength: 4,
                            // Over the limit: 413 too_large (see app.ts).
                            maxLength: maxImageChars,
                            // Plain base64, no data: prefix, no whitespace.
                            pattern: "^[A-Za-z0-9+/]+={0,2}$",
                        },
                        mimeType: { type: "string", enum: [...BOARD_IMAGE_TYPES] },
                        previousText: {
                            type: "string",
                            maxLength: limits.maxBoardPreviousTextChars,
                        },
                    },
                },
            },
        },
        async (request, reply) => {
            const { image, mimeType } = request.body;
            const previousText = request.body.previousText?.trim() ?? "";
            const detail = request.query.detail ?? config.board.imageDetail;
            const bytes = Buffer.from(image, "base64");

            if (bytes.length > limits.maxBoardImageBytes) {
                return sendError(
                    reply,
                    413,
                    "too_large",
                    `Images may be at most ${Math.floor(limits.maxBoardImageBytes / 1024)} KB.`
                );
            }

            if (detectImageType(bytes) !== mimeType) {
                return sendError(
                    reply,
                    400,
                    "unsupported_image",
                    "The image is not a valid JPEG, PNG or WebP of the declared type."
                );
            }

            const user = userOf(request);
            const reservation = await quota.guard(user, reply, "board_frames", 1);

            if (!reservation) {
                return reply;
            }

            const started = Date.now();
            const result = await ai.chat.complete({
                messages: buildBoardMessages(
                    `data:${mimeType};base64,${image}`,
                    detail,
                    previousText
                ),
                reasoningEffort: config.features.board.effort,
                maxCompletionTokens: config.features.board.maxCompletionTokens,
                json: true,
                cacheKey: promptCacheKey(config, user.id, "board"),
            });
            const latencyMs = Date.now() - started;

            if (!result.ok) {
                await quota.refund(reservation, request.log);
                request.log.error(
                    { feature: "board", errorKind: result.errorKind, detail: result.error },
                    "ai_error"
                );
                return sendAiError(reply, result.errorKind);
            }

            // OpenAI has billed the call, so its cost counts even when the
            // output turns out to be unusable.
            const costUsd = chatCostUsd(result.data.usage, config.prices);
            await quota.recordCost(user, costUsd, request.log, reservation.day);

            const board = parseBoardResult(result.data.text);

            const logFields = {
                feature: "board",
                user: user.id,
                model: ai.chat.model,
                imageBytes: bytes.length,
                mimeType,
                detail,
                previousTextChars: previousText.length,
                usage: result.data.usage,
                costUsd,
                latencyMs,
            };

            if (!board) {
                await quota.refund(reservation, request.log);
                request.log.error(logFields, "ai_invalid_json");
                return sendError(
                    reply,
                    502,
                    "upstream_failed",
                    "Board reading returned invalid output."
                );
            }

            request.log.info(
                {
                    ...logFields,
                    hasContent: board.hasContent,
                    kind: board.kind,
                    textChars: board.text.length,
                },
                "ai_usage"
            );

            return {
                ok: true,
                ...board,
                ...(request.authMethod?.kind === "dev"
                    ? {
                          debug: {
                              model: ai.chat.model,
                              detail,
                              usage: result.data.usage,
                              costUsd,
                              latencyMs,
                          },
                      }
                    : {}),
            };
        }
    );
}
