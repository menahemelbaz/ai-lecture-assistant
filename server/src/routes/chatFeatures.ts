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
// Every quiz question is checked by a second model call before it is returned.
// A rejected one is replaced once, if time allows; the request still uses one
// question of the set.
//
// Every summary is checked by a second model call, which may correct or remove
// single lines. The check is part of the same AI action, and if it fails the
// summary is returned as it was written.
//
// Response shapes mirror the extension's existing types (AskLectureResponse,
// QuizTopicsResponse, QuizQuestionResponse) so the extension side of the
// migration stays small. The summary comes back as Markdown; the extension
// keeps building the printable HTML itself (src/background/summaryHtml.ts).
//
// Size limits come from JSON schemas: a field over its limit is rejected with
// 413 / too_large before any OpenAI call (see the error handler in app.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AiErrorKind, ChatMessage } from "../ai.js";
import type { ReasoningSettings } from "../config.js";
import { promptCacheKey, userOf, type RouteDeps } from "./types.js";
import { sendAiError, sendError } from "../errors.js";
import { parseModelJson } from "../modelJson.js";
import { chatCostUsd, type QuotaUser, type Reservation } from "../quota.js";
import {
  buildAskMessages,
  buildQuizCheckMessages,
  buildQuizQuestionMessages,
  buildQuizTopicsMessages,
  buildSummaryCheckMessages,
  buildSummaryMessages,
  MAX_SUMMARY_CORRECTIONS,
} from "../prompts.js";

/**
 * Guards against an essentially empty transcript. Whether there is enough to
 * practice is otherwise left to the model, which returns no topics.
 */
const MIN_QUIZ_TRANSCRIPT_LENGTH = 20;

/** A quiz set id is a UUID; the pattern also bounds its length. */
const QUIZ_SET_ID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

type Feature = "ask" | "summary" | "summary_check" | "quiz_topics" | "quiz_question" | "quiz_check";

type ChatOutcome = { ok: true; text: string } | { ok: false; errorKind: AiErrorKind };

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

interface QuizQuestion {
  question: string;
  options: QuizOption[];
}

type QuizQuestionOutcome =
  | { ok: true; question: QuizQuestion }
  | { ok: false; reason: "ai_error"; errorKind: AiErrorKind }
  | { ok: false; reason: "malformed" | "rejected" };

/** What the check model returns about a question. */
interface QuizCheck {
  correctOptions: number[];
  consistentWithLecture: boolean;
}

/** Why the check refused a question. The only detail about it that is logged. */
type QuizRejection =
  "inconsistent_with_lecture" | "no_answer" | "multiple_answers" | "different_answer";

/** One line of the summary to replace; an empty text removes it. */
interface SummaryCorrection {
  /** Index of the line in the summary, from 0. */
  line: number;
  text: string;
}

/**
 * A relation in the summary, as the check model compared it with the lecture.
 * Only the fields that are counted for the log; the claim's text is never read.
 */
interface SummaryClaim {
  /** Index of the line in the summary, from 0. */
  line: number;
  summaryStatus: string;
  lectureStatus: string;
}

const CLAIM_STATUSES = ["known", "proven", "assumed", "open"];

const MALFORMED_QUESTION_MESSAGE = "Question generation returned a malformed question.";
const REJECTED_QUESTION_MESSAGE = "Could not generate a reliable question. Please try again.";

function parseJson(text: string): unknown {
  try {
    return parseModelJson(text);
  } catch {
    return null;
  }
}

function isValidQuizCheck(value: unknown, optionCount: number): value is QuizCheck {
  if (!value || typeof value !== "object") {
    return false;
  }

  const { correctOptions, consistentWithLecture } = value as Partial<Record<string, unknown>>;

  return (
    typeof consistentWithLecture === "boolean" &&
    Array.isArray(correctOptions) &&
    correctOptions.every((i) => Number.isInteger(i) && i >= 0 && i < optionCount) &&
    new Set(correctOptions).size === correctOptions.length
  );
}

/** null = the question is accepted. */
function findQuizRejection(question: QuizQuestion, check: QuizCheck): QuizRejection | null {
  if (!check.consistentWithLecture) {
    return "inconsistent_with_lecture";
  }

  if (check.correctOptions.length === 0) {
    return "no_answer";
  }

  if (check.correctOptions.length > 1) {
    return "multiple_answers";
  }

  return question.options[check.correctOptions[0]].isCorrect ? null : "different_answer";
}

/** null = the reply is invalid, and none of it may be used. */
function readSummaryCorrections(value: unknown, lineCount: number): SummaryCorrection[] | null {
  const corrections = (value as { corrections?: unknown } | null)?.corrections;

  if (!Array.isArray(corrections) || corrections.length > MAX_SUMMARY_CORRECTIONS) {
    return null;
  }

  const allValid = corrections.every(
    (item): item is SummaryCorrection =>
      !!item &&
      typeof item === "object" &&
      Number.isInteger(item.line) &&
      item.line >= 0 &&
      item.line < lineCount &&
      typeof item.text === "string" &&
      !/[\u0000-\u001f\u2028\u2029]/.test(item.text),
  );

  if (!allValid || new Set(corrections.map((item) => item.line)).size !== corrections.length) {
    return null;
  }

  return corrections;
}

/** null = the claims are missing or malformed. They are only counted for the log. */
function readSummaryClaims(value: unknown, lineCount: number): SummaryClaim[] | null {
  const claims = (value as { claims?: unknown } | null)?.claims;

  if (!Array.isArray(claims)) {
    return null;
  }

  const allValid = claims.every(
    (item): item is SummaryClaim =>
      !!item &&
      typeof item === "object" &&
      Number.isInteger(item.line) &&
      item.line >= 0 &&
      item.line < lineCount &&
      CLAIM_STATUSES.includes(item.summaryStatus) &&
      [...CLAIM_STATUSES, "unsupported"].includes(item.lectureStatus),
  );

  return allValid ? claims : null;
}

/** Counts claims that should have led to a correction of their line, but did not. */
function countUnresolvedClaims(claims: SummaryClaim[], corrections: SummaryCorrection[]): number {
  const correctedLines = new Set(corrections.map(({ line }) => line));
  const isEstablished = (status: string) => status === "known" || status === "proven";

  return claims.filter(
    ({ line, summaryStatus, lectureStatus }) =>
      isEstablished(summaryStatus) && !isEstablished(lectureStatus) && !correctedLines.has(line),
  ).length;
}

/** Replaces or removes the corrected lines; every other line stays exactly as it is. */
function applySummaryCorrections(lines: string[], corrections: SummaryCorrection[]): string {
  const textByLine = new Map(corrections.map(({ line, text }) => [line, text]));

  return lines
    .map((line, index) => textByLine.get(index) ?? line)
    .filter((line, index) => !textByLine.has(index) || line.trim() !== "")
    .join("\n");
}

function isValidQuizQuestion(value: unknown): value is QuizQuestion {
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
      opt.explanation.trim().length > 0,
  );

  if (!allOptionsValid) {
    return false;
  }

  return candidate.options.filter((opt) => opt.isCorrect === true).length === 1;
}

export async function chatFeatureRoutes(
  app: FastifyInstance,
  { config, ai, store, quota }: RouteDeps,
): Promise<void> {
  const { limits } = config;

  const transcriptSchema = {
    type: "string",
    maxLength: limits.maxTranscriptChars,
  } as const;

  // Same key per user and feature: cache hits on the shared transcript prefix.
  const cacheKeyFor = (user: QuotaUser, feature: Feature) =>
    promptCacheKey(config, user.id, feature);

  // Runs one chat completion, records its estimated cost and logs its token
  // usage. Sends nothing: on failure the caller refunds, then sends.
  async function runChat(
    request: FastifyRequest,
    user: QuotaUser,
    feature: Feature,
    settings: ReasoningSettings,
    messages: ChatMessage[],
    options: { json?: boolean; day?: string; timeoutMs?: number } = {},
  ): Promise<ChatOutcome> {
    const result = await ai.chat.complete({
      messages,
      reasoningEffort: settings.effort,
      maxCompletionTokens: settings.maxCompletionTokens,
      json: options.json ?? false,
      cacheKey: cacheKeyFor(user, feature),
      timeoutMs: options.timeoutMs,
    });

    if (!result.ok) {
      request.log.error({ feature, errorKind: result.errorKind, detail: result.error }, "ai_error");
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
      "ai_usage",
    );

    return { ok: true, text: result.data.text };
  }

  // ask and summary: one action, refunded if the call fails. `day` is the day
  // it was charged to, for the cost of further calls of the same request.
  async function runChargedChat(
    request: FastifyRequest,
    reply: FastifyReply,
    feature: "ask" | "summary",
    settings: ReasoningSettings,
    messages: ChatMessage[],
    timeoutMs?: number,
  ): Promise<{ text: string; day: string } | null> {
    const user = userOf(request);
    const reservation = await quota.guard(user, reply, "ai_actions", 1);

    if (!reservation) {
      return null;
    }

    const outcome = await runChat(request, user, feature, settings, messages, {
      day: reservation.day,
      timeoutMs,
    });

    if (!outcome.ok) {
      await quota.refund(reservation, request.log);
      sendAiError(reply, outcome.errorKind);
      return null;
    }

    return { text: outcome.text, day: reservation.day };
  }

  // Asks the check model for errors in a summary and applies its corrections.
  // If the check fails in any way (no time left, provider error, timeout,
  // invalid output), the summary is returned as it was written.
  async function checkSummary(
    request: FastifyRequest,
    transcript: string,
    summary: string,
    day: string,
    timeoutMs: number,
  ): Promise<string> {
    const keepOriginal = (cause: string) => {
      request.log.warn({ cause }, "summary_check_failed");
      return summary;
    };

    if (timeoutMs < config.summaryTime.minCheckMs) {
      return keepOriginal("no_time_left");
    }

    const outcome = await runChat(
      request,
      userOf(request),
      "summary_check",
      config.features.summaryCheck,
      buildSummaryCheckMessages(transcript, summary),
      { json: true, day, timeoutMs },
    );

    if (!outcome.ok) {
      return keepOriginal(outcome.errorKind);
    }

    const lines = summary.split("\n");
    const check = parseJson(outcome.text);
    const corrections = readSummaryCorrections(check, lines.length);

    if (!corrections) {
      return keepOriginal("invalid_output");
    }

    const corrected = applySummaryCorrections(lines, corrections);

    if (!corrected.trim()) {
      return keepOriginal("empty_result");
    }

    // Numbers only: claims quote the summary and the lecture. Unusable claims
    // leave their two numbers out of the log and change nothing else.
    const claims = readSummaryClaims(check, lines.length);
    request.log.info(
      {
        corrections: corrections.length,
        ...(claims && {
          claims: claims.length,
          unresolved: countUnresolvedClaims(claims, corrections),
        }),
      },
      "summary_checked",
    );
    return corrected;
  }

  // Asks the check model about a question. If the check itself fails (provider
  // error, timeout, invalid output) the question is accepted: an outage of the
  // check must not disable the quiz.
  async function checkQuizQuestion(
    request: FastifyRequest,
    user: QuotaUser,
    transcript: string,
    question: QuizQuestion,
    attempt: number,
    timeoutMs: number,
  ): Promise<QuizRejection | null> {
    if (timeoutMs <= 0) {
      request.log.warn({ attempt, cause: "no_time_left" }, "quiz_check_failed");
      return null;
    }

    const outcome = await runChat(
      request,
      user,
      "quiz_check",
      config.features.quizCheck,
      buildQuizCheckMessages(
        transcript,
        question.question,
        question.options.map((opt) => opt.text),
      ),
      { json: true, timeoutMs },
    );

    if (!outcome.ok) {
      request.log.warn({ attempt, cause: outcome.errorKind }, "quiz_check_failed");
      return null;
    }

    const check = parseJson(outcome.text);

    if (!isValidQuizCheck(check, question.options.length)) {
      request.log.warn({ attempt, cause: "invalid_output" }, "quiz_check_failed");
      return null;
    }

    const rejection = findQuizRejection(question, check);

    if (rejection) {
      request.log.warn({ attempt, reason: rejection }, "quiz_question_rejected");
    }

    return rejection;
  }

  // Generates a question and checks it; a rejected one is replaced once if
  // there is time. Sends and refunds nothing: that is up to the caller.
  async function createQuizQuestion(
    request: FastifyRequest,
    user: QuotaUser,
    topic: string,
    transcript: string,
    previousQuestions: string[],
    deadline: number,
  ): Promise<QuizQuestionOutcome> {
    const timeLeft = () => deadline - quota.now().getTime();
    let rejectedQuestion: string | undefined;

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1 && timeLeft() < config.quizQuestionTime.minSecondAttemptMs) {
        request.log.warn({ attempt }, "quiz_question_no_time_left");
        break;
      }

      const outcome = await runChat(
        request,
        user,
        "quiz_question",
        config.features.quizQuestion,
        buildQuizQuestionMessages(topic, transcript, previousQuestions, rejectedQuestion),
        // At least 1 ms: a slow database must not turn into an invalid timeout.
        { json: true, timeoutMs: Math.max(1, timeLeft()) },
      );

      if (!outcome.ok) {
        return { ok: false, reason: "ai_error", errorKind: outcome.errorKind };
      }

      const parsed = parseJson(outcome.text);

      if (!isValidQuizQuestion(parsed)) {
        request.log.error({ feature: "quiz_question" }, "ai_invalid_json");
        return { ok: false, reason: "malformed" };
      }

      const question: QuizQuestion = {
        question: parsed.question.trim(),
        options: parsed.options.map((opt) => ({
          text: opt.text.trim(),
          isCorrect: opt.isCorrect,
          explanation: opt.explanation.trim(),
        })),
      };

      const rejection = await checkQuizQuestion(
        request,
        user,
        transcript,
        question,
        attempt,
        timeLeft(),
      );

      if (!rejection) {
        return { ok: true, question };
      }

      rejectedQuestion = question.question;
    }

    return { ok: false, reason: "rejected" };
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
        buildAskMessages(question, transcript),
      );

      return answer === null ? reply : { ok: true, answer: answer.text };
    },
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
      const deadline = quota.now().getTime() + config.summaryTime.totalMs;
      const timeLeft = () => deadline - quota.now().getTime();
      const transcript = request.body.transcript.trim();

      const summary = await runChargedChat(
        request,
        reply,
        "summary",
        config.features.summary,
        buildSummaryMessages(transcript),
        Math.min(config.openaiTimeoutMs, timeLeft()),
      );

      if (summary === null) {
        return reply;
      }

      return {
        ok: true,
        summary: await checkSummary(request, transcript, summary.text, summary.day, timeLeft()),
      };
    },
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
      const reservation: Reservation | null = await quota.guard(user, reply, "ai_actions", 1);

      if (!reservation) {
        return reply;
      }

      const outcome = await runChat(
        request,
        user,
        "quiz_topics",
        config.features.quizTopics,
        buildQuizTopicsMessages(transcript),
        { json: true, day: reservation.day },
      );

      if (!outcome.ok) {
        await quota.refund(reservation, request.log);
        return sendAiError(reply, outcome.errorKind);
      }

      let parsed: unknown;
      try {
        parsed = parseModelJson(outcome.text);
      } catch {
        await quota.refund(reservation, request.log);
        request.log.error({ feature: "quiz_topics" }, "ai_invalid_json");
        return sendError(reply, 502, "upstream_failed", "Topic mapping returned invalid output.");
      }

      const rawTopics = (parsed as { topics?: unknown }).topics;
      const topics = Array.isArray(rawTopics)
        ? rawTopics
            .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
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
          new Date(now.getTime() - config.quizSets.maxAgeMs),
        );
      } catch (err) {
        await quota.refund(reservation, request.log);
        throw err;
      }

      return { ok: true, enoughContent: true, topics, quizSetId };
    },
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
      const deadline = quota.now().getTime() + config.quizQuestionTime.totalMs;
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
        config.quizSets.maxQuestions,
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

      let outcome: QuizQuestionOutcome;
      try {
        outcome = await createQuizQuestion(
          request,
          user,
          topic,
          transcript,
          previousQuestions,
          deadline,
        );
      } catch (err) {
        await refundSlot();
        throw err;
      }

      if (!outcome.ok) {
        await refundSlot();

        return outcome.reason === "ai_error"
          ? sendAiError(reply, outcome.errorKind)
          : sendError(
              reply,
              502,
              "upstream_failed",
              outcome.reason === "malformed"
                ? MALFORMED_QUESTION_MESSAGE
                : REJECTED_QUESTION_MESSAGE,
            );
      }

      return { ok: true, enoughContent: true, ...outcome.question };
    },
  );
}
