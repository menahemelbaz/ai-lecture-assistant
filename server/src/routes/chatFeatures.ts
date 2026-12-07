// Text features built on the chat model:
//   POST /v1/ask           { question, transcript }           -> { ok, answer }
//   POST /v1/summary       { transcript }                     -> { ok, summary }
//   POST /v1/quiz/topics   { transcript }                     -> { ok, enoughContent, topics?, quizSetId? }
//   POST /v1/quiz/question { quizSetId, transcript, topic, previousQuestions? }
//                                                             -> { ok, enoughContent, question?, options? }
//
// Quotas: ask and summary reserve one AI action. A quiz set is one action:
// /v1/quiz/topics reserves it and returns a quizSetId; up to 5
// /v1/quiz/question calls with that id are not charged as actions. Every
// reservation is refunded when the call fails or returns nothing usable.
//
// Response shapes mirror the extension's existing types (AskLectureResponse,
// QuizTopicsResponse, QuizQuestionResponse) so the extension side of the
// migration stays small. The summary comes back as Markdown; the extension
// keeps building the printable HTML itself (src/background/summaryHtml.ts).
//
// Size limits come from JSON schemas: a field over its limit is rejected with
// 413 / too_large before any OpenAI call (see the error handler in app.ts).

import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AiErrorKind, ChatMessage } from "../ai.js";
import type { ReasoningSettings } from "../config.js";
import { userOf, type RouteDeps } from "./types.js";
import { sendAiError, sendError } from "../errors.js";
import { chatCostUsd, type QuotaUser, type Reservation } from "../quota.js";
import {
    buildAskMessages,
    buildQuizQuestionMessages,
    buildQuizTopicsMessages,
    buildSummaryMessages,
} from "../prompts.js";

// Guards against an essentially empty transcript. Whether there is enough to
// practice is otherwise left to the model, which returns no topics.
const MIN_QUIZ_TRANSCRIPT_LENGTH = 20;

// A quiz set id is a UUID; the pattern also bounds its length.
const QUIZ_SET_ID_PATTERN =
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

type Feature = "ask" | "summary" | "quiz_topics" | "quiz_question";

type ChatOutcome =
    | { ok: true; text: string }
    | { ok: false; errorKind: AiErrorKind };

const QUIZ_SET_MESSAGES = {
    not_found: "This quiz set does not exist. Start a new quiz.",
    expired: "This quiz set has expired. Start a new quiz.",
    exhausted: "All questions of this quiz set are used. Start a new quiz.",
} as const;

interface QuizOption {
    text: string;
    isCorrect: boolean;
    explanation: string;
}

function isValidQuizQuestion(
    value: unknown
): value is { question: string; options: QuizOption[] } {
    if (!value || typeof value !== "object") {
        return false;
    }

    const candidate = value as { question?: unknown; options?: unknown };

    if (typeof candidate.question !== "string" || !candidate.question.trim()) {
        return false;
    }

    if (!Array.isArray(candidate.options) || candidate.options.length !== 4) {
        return false;
    }

    const allOptionsValid = candidate.options.every(
        (opt): boolean =>
            !!opt &&
            typeof opt === "object" &&
            typeof opt.text === "string" &&
            opt.text.trim().length > 0 &&
            typeof opt.isCorrect === "boolean" &&
            typeof opt.explanation === "string" &&
            opt.explanation.trim().length > 0
    );

    if (!allOptionsValid) {
        return false;
    }

    return candidate.options.filter((opt) => opt.isCorrect === true).length === 1;
}

export async function chatFeatureRoutes(
    app: FastifyInstance,
    { config, ai, store, quota }: RouteDeps
): Promise<void> {
    const { limits } = config;

    const transcriptSchema = {
        type: "string",
        maxLength: limits.maxTranscriptChars,
    } as const;

    // OpenAI routes requests with the same prompt_cache_key together, which
    // makes cache hits on the shared transcript prefix much more likely. The
    // key is a hash, so no user id leaves the server.
    function cacheKeyFor(user: QuotaUser, feature: Feature): string | undefined {
        if (!config.promptCacheKeyEnabled) {
            return undefined;
        }

        return createHash("sha256").update(`${user.id}:${feature}`).digest("hex").slice(0, 32);
    }

    // Runs one chat completion, records its estimated cost and logs its token
    // usage. Sends nothing: on failure the caller refunds, then sends.
    async function runChat(
        request: FastifyRequest,
        user: QuotaUser,
        feature: Feature,
        settings: ReasoningSettings,
        messages: ChatMessage[],
        options: { json?: boolean; day?: string } = {}
    ): Promise<ChatOutcome> {
        const result = await ai.chat.complete({
            messages,
            reasoningEffort: settings.effort,
            maxCompletionTokens: settings.maxCompletionTokens,
            json: options.json ?? false,
            cacheKey: cacheKeyFor(user, feature),
        });

        if (!result.ok) {
            request.log.error(
                { feature, errorKind: result.errorKind, detail: result.error },
                "ai_error"
            );
            return { ok: false, errorKind: result.errorKind };
        }

        const costUsd = chatCostUsd(result.data.usage, config.prices);
        await quota.recordCost(user, costUsd, request.log, options.day);

        request.log.info(
            {
                feature,
                user: user.id,
                model: ai.chat.model,
                usage: result.data.usage,
                costUsd,
            },
            "ai_usage"
        );

        return { ok: true, text: result.data.text };
    }

    // ask and summary: one action, refunded if the call fails.
    async function runChargedChat(
        request: FastifyRequest,
        reply: FastifyReply,
        feature: "ask" | "summary",
        settings: ReasoningSettings,
        messages: ChatMessage[]
    ): Promise<string | null> {
        const user = userOf(request);
        const reservation = await quota.guard(user, reply, "ai_actions", 1);

        if (!reservation) {
            return null;
        }

        const outcome = await runChat(request, user, feature, settings, messages, {
            day: reservation.day,
        });

        if (!outcome.ok) {
            await quota.refund(reservation, request.log);
            sendAiError(reply, outcome.errorKind);
            return null;
        }

        return outcome.text;
    }

    app.post<{ Body: { question: string; transcript: string } }>(
        "/v1/ask",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["question", "transcript"],
                    additionalProperties: false,
                    properties: {
                        question: {
                            type: "string",
                            minLength: 1,
                            maxLength: limits.maxQuestionChars,
                        },
                        transcript: transcriptSchema,
                    },
                },
            },
        },
        async (request, reply) => {
            const question = request.body.question.trim();
            const transcript = request.body.transcript.trim();

            const answer = await runChargedChat(
                request,
                reply,
                "ask",
                config.features.ask,
                buildAskMessages(question, transcript)
            );

            return answer === null ? reply : { ok: true, answer };
        }
    );

    app.post<{ Body: { transcript: string } }>(
        "/v1/summary",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["transcript"],
                    additionalProperties: false,
                    properties: {
                        transcript: { ...transcriptSchema, minLength: 1 },
                    },
                },
            },
        },
        async (request, reply) => {
            const summary = await runChargedChat(
                request,
                reply,
                "summary",
                config.features.summary,
                buildSummaryMessages(request.body.transcript.trim())
            );

            return summary === null ? reply : { ok: true, summary };
        }
    );

    app.post<{ Body: { transcript: string } }>(
        "/v1/quiz/topics",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["transcript"],
                    additionalProperties: false,
                    properties: { transcript: transcriptSchema },
                },
            },
        },
        async (request, reply) => {
            const transcript = request.body.transcript.trim();

            // Not charged: the model is not called.
            if (transcript.length < MIN_QUIZ_TRANSCRIPT_LENGTH) {
                return { ok: true, enoughContent: false };
            }

            const user = userOf(request);
            const reservation: Reservation | null = await quota.guard(
                user,
                reply,
                "ai_actions",
                1
            );

            if (!reservation) {
                return reply;
            }

            const outcome = await runChat(
                request,
                user,
                "quiz_topics",
                config.features.quizTopics,
                buildQuizTopicsMessages(transcript),
                { json: true, day: reservation.day }
            );

            if (!outcome.ok) {
                await quota.refund(reservation, request.log);
                return sendAiError(reply, outcome.errorKind);
            }

            let parsed: unknown;
            try {
                parsed = JSON.parse(outcome.text);
            } catch {
                await quota.refund(reservation, request.log);
                request.log.error({ feature: "quiz_topics" }, "ai_invalid_json");
                return sendError(
                    reply,
                    502,
                    "upstream_failed",
                    "Topic mapping returned invalid output."
                );
            }

            const rawTopics = (parsed as { topics?: unknown }).topics;
            const topics = Array.isArray(rawTopics)
                ? rawTopics
                      .filter(
                          (t): t is string =>
                              typeof t === "string" && t.trim().length > 0
                      )
                      .map((t) => t.trim())
                      .slice(0, 4)
                : [];

            // Not enough content to practice: the set never starts, so the
            // action is given back.
            if (topics.length === 0) {
                await quota.refund(reservation, request.log);
                return { ok: true, enoughContent: false };
            }

            const now = quota.now();
            let quizSetId: string;
            try {
                quizSetId = await store.createQuizSet(
                    user.id,
                    now,
                    new Date(now.getTime() - config.quizSets.maxAgeMs)
                );
            } catch (err) {
                await quota.refund(reservation, request.log);
                throw err;
            }

            return { ok: true, enoughContent: true, topics, quizSetId };
        }
    );

    app.post<{
        Body: {
            quizSetId: string;
            transcript: string;
            topic: string;
            previousQuestions?: string[];
        };
    }>(
        "/v1/quiz/question",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["quizSetId", "transcript", "topic"],
                    additionalProperties: false,
                    properties: {
                        quizSetId: {
                            type: "string",
                            maxLength: 36,
                            pattern: QUIZ_SET_ID_PATTERN,
                        },
                        transcript: transcriptSchema,
                        topic: {
                            type: "string",
                            minLength: 1,
                            maxLength: limits.maxTopicChars,
                        },
                        previousQuestions: {
                            type: "array",
                            maxItems: limits.maxPreviousQuestions,
                            items: {
                                type: "string",
                                maxLength: limits.maxPreviousQuestionChars,
                            },
                        },
                    },
                },
            },
        },
        async (request, reply) => {
            const quizSetId = request.body.quizSetId.toLowerCase();
            const transcript = request.body.transcript.trim();
            const topic = request.body.topic.trim();
            const previousQuestions = (request.body.previousQuestions ?? [])
                .map((q) => q.trim())
                .filter((q) => q.length > 0);

            if (transcript.length < MIN_QUIZ_TRANSCRIPT_LENGTH) {
                return { ok: true, enoughContent: false };
            }

            const user = userOf(request);

            if (!(await quota.checkFreeTier(user, reply))) {
                return reply;
            }

            const now = quota.now();
            const slot = await store.useQuizQuestion(
                quizSetId,
                user.id,
                new Date(now.getTime() - config.quizSets.maxAgeMs),
                config.quizSets.maxQuestions
            );

            if (!slot.ok) {
                return sendError(reply, 409, "quiz_set_invalid", QUIZ_SET_MESSAGES[slot.reason], {
                    reason: slot.reason,
                });
            }

            const refundSlot = async () => {
                try {
                    await store.refundQuizQuestion(quizSetId, user.id);
                } catch (err) {
                    request.log.error({ err }, "quiz_slot_refund_failed");
                }
            };

            const outcome = await runChat(
                request,
                user,
                "quiz_question",
                config.features.quizQuestion,
                buildQuizQuestionMessages(topic, transcript, previousQuestions),
                { json: true }
            );

            if (!outcome.ok) {
                await refundSlot();
                return sendAiError(reply, outcome.errorKind);
            }

            let parsed: unknown;
            try {
                parsed = JSON.parse(outcome.text);
            } catch {
                parsed = null;
            }

            if (!isValidQuizQuestion(parsed)) {
                await refundSlot();
                request.log.error({ feature: "quiz_question" }, "ai_invalid_json");
                return sendError(
                    reply,
                    502,
                    "upstream_failed",
                    "Question generation returned a malformed question."
                );
            }

            return {
                ok: true,
                enoughContent: true,
                question: parsed.question.trim(),
                options: parsed.options.map((opt) => ({
                    text: opt.text.trim(),
                    isCorrect: opt.isCorrect,
                    explanation: opt.explanation.trim(),
                })),
            };
        }
    );
}
