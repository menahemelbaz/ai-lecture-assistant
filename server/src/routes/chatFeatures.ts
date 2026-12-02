// Text features built on the chat model:
//   POST /v1/ask           { question, transcript }           -> { ok, answer }
//   POST /v1/summary       { transcript }                     -> { ok, summary }
//   POST /v1/quiz/topics   { transcript }                     -> { ok, enoughContent, topics? }
//   POST /v1/quiz/question { transcript, topic, previousQuestions? }
//                                                             -> { ok, enoughContent, question?, options? }
//
// Response shapes mirror the extension's existing types (AskLectureResponse,
// QuizTopicsResponse, QuizQuestionResponse) so the extension side of the
// migration stays small. The summary comes back as Markdown; the extension
// keeps building the printable HTML itself (src/background/summaryHtml.ts).
//
// Size limits come from JSON schemas: a field over its limit is rejected with
// 413 / too_large before any OpenAI call (see the error handler in app.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ChatMessage } from "../ai.js";
import type { ReasoningSettings } from "../config.js";
import type { RouteDeps } from "./types.js";
import { sendAiError } from "../errors.js";
import {
    buildAskMessages,
    buildQuizQuestionMessages,
    buildQuizTopicsMessages,
    buildSummaryMessages,
} from "../prompts.js";

// Guards against an essentially empty transcript. Whether there is enough to
// practice is otherwise left to the model, which returns no topics.
const MIN_QUIZ_TRANSCRIPT_LENGTH = 20;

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
    { config, ai }: RouteDeps
): Promise<void> {
    const { limits } = config;

    const transcriptSchema = {
        type: "string",
        maxLength: limits.maxTranscriptChars,
    } as const;

    // Runs one chat completion and logs its token usage. Returns the model's
    // text, or null after sending an error response.
    async function runChat(
        request: FastifyRequest,
        reply: FastifyReply,
        feature: string,
        settings: ReasoningSettings,
        messages: ChatMessage[],
        json = false
    ): Promise<string | null> {
        const result = await ai.chat.complete({
            messages,
            reasoningEffort: settings.effort,
            maxCompletionTokens: settings.maxCompletionTokens,
            json,
        });

        if (!result.ok) {
            request.log.error(
                { feature, errorKind: result.errorKind, detail: result.error },
                "ai_error"
            );
            sendAiError(reply, result.errorKind);
            return null;
        }

        request.log.info(
            {
                feature,
                user: request.user?.id,
                model: ai.chat.model,
                usage: result.data.usage,
            },
            "ai_usage"
        );

        return result.data.text;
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

            const answer = await runChat(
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
            const summary = await runChat(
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

            if (transcript.length < MIN_QUIZ_TRANSCRIPT_LENGTH) {
                return { ok: true, enoughContent: false };
            }

            const raw = await runChat(
                request,
                reply,
                "quiz_topics",
                config.features.quizTopics,
                buildQuizTopicsMessages(transcript),
                true
            );

            if (raw === null) {
                return reply;
            }

            let parsed: unknown;
            try {
                parsed = JSON.parse(raw);
            } catch {
                request.log.error({ feature: "quiz_topics" }, "ai_invalid_json");
                return reply.code(502).send({
                    ok: false,
                    errorKind: "upstream_failed",
                    error: "Topic mapping returned invalid output.",
                });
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

            if (topics.length === 0) {
                return { ok: true, enoughContent: false };
            }

            return { ok: true, enoughContent: true, topics };
        }
    );

    app.post<{
        Body: { transcript: string; topic: string; previousQuestions?: string[] };
    }>(
        "/v1/quiz/question",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["transcript", "topic"],
                    additionalProperties: false,
                    properties: {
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
            const transcript = request.body.transcript.trim();
            const topic = request.body.topic.trim();
            const previousQuestions = (request.body.previousQuestions ?? [])
                .map((q) => q.trim())
                .filter((q) => q.length > 0);

            if (transcript.length < MIN_QUIZ_TRANSCRIPT_LENGTH) {
                return { ok: true, enoughContent: false };
            }

            const raw = await runChat(
                request,
                reply,
                "quiz_question",
                config.features.quizQuestion,
                buildQuizQuestionMessages(topic, transcript, previousQuestions),
                true
            );

            if (raw === null) {
                return reply;
            }

            let parsed: unknown;
            try {
                parsed = JSON.parse(raw);
            } catch {
                parsed = null;
            }

            if (!isValidQuizQuestion(parsed)) {
                request.log.error({ feature: "quiz_question" }, "ai_invalid_json");
                return reply.code(502).send({
                    ok: false,
                    errorKind: "upstream_failed",
                    error: "Question generation returned a malformed question.",
                });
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
