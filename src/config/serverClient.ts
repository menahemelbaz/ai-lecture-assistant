// REST client for the extension's server. Used by the background service
// worker and by the offscreen document; each supplies its own way to read the
// session token (see src/background/serverApi.ts, src/offscreen/serverApi.ts).
//
// Every call resolves to a ServerResult and never throws. Response shapes are
// validated here, so callers can trust `data`. Nothing is retried here: ask,
// summary and quiz calls may each cost the user an AI action.
//
// Never logged: tokens, transcripts, questions, audio.

import { SERVER_BASE_URL } from "./server.js";

/** Transcription and summary wait for the server's own OpenAI timeout (60 s). */
const LONG_TIMEOUT_MS = 75_000;

/**
 * Chrome terminates a service worker whose fetch gets no response within 30 s,
 * so every call the background makes itself must give up before that.
 */
const DEFAULT_TIMEOUT_MS = 28_000;

const FALLBACK_LIMITS: ServerLimits = {
  maxTranscriptChars: 200_000,
  maxQuestionChars: 2_000,
};

const SERVER_ERROR_KINDS: ReadonlySet<string> = new Set<ServerErrorKind>([
  "invalid_request",
  "too_large",
  "unsupported_audio",
  "service_busy",
  "timeout",
  "upstream_failed",
  "not_found",
  "internal",
  "quota_exceeded",
  "free_tier_paused",
  "quiz_set_invalid",
  "rate_limited",
]);

export interface ServerLimits {
  maxTranscriptChars: number;
  maxQuestionChars: number;
}

export type QuizTopicsData =
  { enoughContent: false } | { enoughContent: true; topics: string[]; quizSetId: string };

export type QuizQuestionData =
  { enoughContent: false } | { enoughContent: true; question: string; options: QuizOption[] };

export interface SessionTokenSource {
  /** The current session token, or null when signed out. */
  getToken(): Promise<string | null>;
  /** The server answered 401 to a request made with this token. */
  onRejected(token: string): Promise<void>;
}

interface RequestOptions<T> {
  method: "GET" | "POST" | "DELETE";
  path: string;
  /** null for public endpoints. */
  tokenSource: SessionTokenSource | null;
  contentType?: string;
  body?: BodyInit;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Returns null when the body does not have the expected shape. */
  parse: (body: Record<string, unknown>) => T | null;
}

function fail(errorKind: ServerErrorKind, error: string): ServerFailure {
  return { ok: false, errorKind, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseFailure(body: unknown, status: number): ServerFailure {
  if (
    !isRecord(body) ||
    typeof body.errorKind !== "string" ||
    !SERVER_ERROR_KINDS.has(body.errorKind)
  ) {
    return fail("request_failed", `The server returned an unexpected response (${status}).`);
  }

  const failure = fail(
    body.errorKind as ServerErrorKind,
    isNonEmptyString(body.error) ? body.error : `The server returned ${status}.`,
  );

  if (typeof body.resetsAt === "string" && Number.isFinite(Date.parse(body.resetsAt))) {
    failure.resetsAt = body.resetsAt;
  }

  if (body.quota === "audio" || body.quota === "ai_actions" || body.quota === "board_frames") {
    failure.quota = body.quota;
  }

  if (typeof body.reason === "string") {
    failure.reason = body.reason;
  }

  if (
    typeof body.retryAfterSeconds === "number" &&
    Number.isFinite(body.retryAfterSeconds) &&
    body.retryAfterSeconds > 0
  ) {
    failure.retryAfterSeconds = body.retryAfterSeconds;
  }

  return failure;
}

async function send<T>(options: RequestOptions<T>): Promise<ServerResult<T>> {
  const { tokenSource, signal } = options;
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const timeoutId = setTimeout(abort, options.timeoutMs);

  if (signal?.aborted) {
    abort();
  }
  signal?.addEventListener("abort", abort);

  try {
    const token = tokenSource ? await tokenSource.getToken() : null;

    if (tokenSource && !token) {
      return fail("not_signed_in", "Not signed in.");
    }

    const headers: Record<string, string> = {};

    if (options.contentType) {
      headers["Content-Type"] = options.contentType;
    }

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(SERVER_BASE_URL + options.path, {
      method: options.method,
      headers,
      body: options.body,
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });

    if (response.status === 401 && tokenSource && token) {
      await tokenSource.onRejected(token).catch(() => {});
      return fail("not_signed_in", "The session is no longer valid.");
    }

    // Read as text first: a connection lost here is a network error, while
    // text that is not JSON is an unrecognized response.
    const text = await response.text();
    let body: unknown = null;

    try {
      body = JSON.parse(text);
    } catch {
      // Handled below as an unexpected response.
    }

    if (!response.ok || !isRecord(body) || body.ok !== true) {
      return parseFailure(body, response.status);
    }

    const data = options.parse(body);

    return data === null
      ? fail("request_failed", "The server returned an unexpected response.")
      : { ok: true, data };
  } catch {
    return fail("network", "Could not reach the server.");
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abort);
  }
}

function parseQuizTopics(body: Record<string, unknown>): QuizTopicsData | null {
  if (body.enoughContent === false) {
    return { enoughContent: false };
  }

  if (
    body.enoughContent !== true ||
    !isNonEmptyString(body.quizSetId) ||
    !Array.isArray(body.topics) ||
    body.topics.length === 0 ||
    !body.topics.every(isNonEmptyString)
  ) {
    return null;
  }

  return { enoughContent: true, topics: body.topics, quizSetId: body.quizSetId };
}

function isQuizOption(value: unknown): value is QuizOption {
  return (
    isRecord(value) &&
    isNonEmptyString(value.text) &&
    typeof value.isCorrect === "boolean" &&
    isNonEmptyString(value.explanation)
  );
}

/** A question needs four options with exactly one correct answer. */
function parseQuizQuestion(body: Record<string, unknown>): QuizQuestionData | null {
  if (body.enoughContent === false) {
    return { enoughContent: false };
  }

  const { question, options } = body;

  if (
    body.enoughContent !== true ||
    !isNonEmptyString(question) ||
    !Array.isArray(options) ||
    options.length !== 4 ||
    !options.every(isQuizOption) ||
    options.filter((option) => option.isCorrect).length !== 1
  ) {
    return null;
  }

  return { enoughContent: true, question, options };
}

const BOARD_KINDS: ReadonlySet<string> = new Set(["slide", "whiteboard", "tablet", "other"]);

function parseBoardReading(body: Record<string, unknown>): BoardReading | null {
  if (typeof body.hasContent !== "boolean" || typeof body.text !== "string") {
    return null;
  }

  return {
    hasContent: body.hasContent,
    kind:
      typeof body.kind === "string" && BOARD_KINDS.has(body.kind)
        ? (body.kind as BoardReading["kind"])
        : "other",
    text: body.text,
  };
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function parseLimits(body: Record<string, unknown>): ServerLimits | null {
  const limits = body.limits;

  if (
    !isRecord(limits) ||
    !isPositiveInteger(limits.maxTranscriptChars) ||
    !isPositiveInteger(limits.maxQuestionChars)
  ) {
    return null;
  }

  return {
    maxTranscriptChars: limits.maxTranscriptChars,
    maxQuestionChars: limits.maxQuestionChars,
  };
}

let cachedLimits: ServerLimits | null = null;

/**
 * The server's size limits, cached in memory. A failed request falls back to
 * the known defaults and is tried again next time.
 */
export async function getServerLimits(): Promise<ServerLimits> {
  if (cachedLimits) {
    return cachedLimits;
  }

  const result = await send({
    method: "GET",
    path: "/v1/config",
    tokenSource: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    parse: parseLimits,
  });

  if (!result.ok) {
    return FALLBACK_LIMITS;
  }

  cachedLimits = result.data;
  return cachedLimits;
}

export function createServerClient(tokenSource: SessionTokenSource) {
  function postJson<T>(
    path: string,
    body: Record<string, unknown>,
    timeoutMs: number,
    parse: (body: Record<string, unknown>) => T | null,
  ): Promise<ServerResult<T>> {
    return send({
      method: "POST",
      path,
      tokenSource,
      contentType: "application/json",
      body: JSON.stringify(body),
      timeoutMs,
      parse,
    });
  }

  return {
    // `wav` is a mono 16-bit PCM WAV file of at most 30 s.
    transcribe(wav: ArrayBuffer, signal?: AbortSignal): Promise<ServerResult<string>> {
      return send({
        method: "POST",
        path: "/v1/transcribe",
        tokenSource,
        contentType: "audio/wav",
        body: wav,
        timeoutMs: LONG_TIMEOUT_MS,
        signal,
        parse: (body) => (typeof body.text === "string" ? body.text : null),
      });
    },

    ask(question: string, transcript: string): Promise<ServerResult<string>> {
      return postJson("/v1/ask", { question, transcript }, DEFAULT_TIMEOUT_MS, (body) =>
        isNonEmptyString(body.answer) ? body.answer : null,
      );
    },

    // Markdown. Too slow for a service worker fetch: offscreen only.
    summary(transcript: string): Promise<ServerResult<string>> {
      return postJson("/v1/summary", { transcript }, LONG_TIMEOUT_MS, (body) =>
        isNonEmptyString(body.summary) ? body.summary : null,
      );
    },

    quizTopics(transcript: string): Promise<ServerResult<QuizTopicsData>> {
      return postJson("/v1/quiz/topics", { transcript }, DEFAULT_TIMEOUT_MS, parseQuizTopics);
    },

    quizQuestion(request: {
      quizSetId: string;
      transcript: string;
      topic: string;
      previousQuestions: string[];
    }): Promise<ServerResult<QuizQuestionData>> {
      return postJson("/v1/quiz/question", request, DEFAULT_TIMEOUT_MS, parseQuizQuestion);
    },

    // One board frame (JPEG, plain base64). The image detail is the server's
    // choice: no ?detail is ever sent.
    board(request: {
      image: string;
      mimeType: "image/jpeg";
      previousText?: string;
    }): Promise<ServerResult<BoardReading>> {
      return postJson("/v1/board", request, DEFAULT_TIMEOUT_MS, parseBoardReading);
    },

    // Deletes the signed-in user on the server. No body, no Content-Type.
    deleteAccount(): Promise<ServerResult<true>> {
      return send({
        method: "DELETE",
        path: "/v1/account",
        tokenSource,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        parse: () => true,
      });
    },
  };
}
