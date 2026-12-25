// Server configuration, read once from environment variables at startup.
//
// Every limit that protects the OpenAI bill lives here so it can be tuned on
// the hosting platform without a code change or an extension release.

import type { ImageDetail } from "./ai.js";

export interface ReasoningSettings {
  /**
   * Passed to OpenAI as `reasoning_effort`. Low effort keeps answers fast and
   * avoids paying for reasoning tokens the features don't need.
   */
  effort: "none" | "low" | "medium" | "high";
  /** Upper bound on output tokens (including reasoning tokens) per request. */
  maxCompletionTokens: number;
}

/**
 * "free" is every account's default. "tester" is for the owner's own testing
 * and is set only with scripts/set-plan.mjs, never through the API. A paid plan
 * is added here (and in `plans` below, and in KNOWN_PLANS in auth.ts) with its
 * own limits; quota.ts skips the free-tier budget for any plan whose
 * `countsTowardFreeTierBudget` is false.
 */
export type PlanName = "free" | "tester";

export interface PlanLimits {
  dailyAudioSeconds: number;
  dailyAiActions: number;
  /** Board capture frames (POST /v1/board). Not AI actions: a separate counter. */
  dailyBoardFrames: number;
  /** Free plans share the monthly free-tier budget and pause when it is spent. */
  countsTowardFreeTierBudget: boolean;
}

export interface Prices {
  /** USD per audio minute (gpt-transcribe, billed per second). */
  transcribePerMinute: number;
  /** USD per 1M tokens. Reasoning tokens are part of completion tokens. */
  chatInputPerMillion: number;
  chatCachedInputPerMillion: number;
  chatOutputPerMillion: number;
}

export interface ServerConfig {
  port: number;
  host: string;
  openaiApiKey: string;
  /**
   * Optional shared test token mapped to the 'dev' user (local smoke tests).
   * null = dev auth disabled. Not set on Render (removed Dec 12, 2026).
   */
  devAuthToken: string | null;
  auth: {
    /**
     * OAuth client ID (type "Web application") the extension signs in
     * with; the `aud` every Google ID token must carry. Public value.
     */
    googleClientId: string;
    sessionTtlMs: number;
  };
  openaiTimeoutMs: number;
  database: {
    url: string;
    /**
     * "verify" (DATABASE_SSL=true): TLS with certificate verification; "no-verify": TLS without
     * it. Off by default (Render's internal URL needs no TLS).
     */
    ssl: false | "verify" | "no-verify";
    poolMax: number;
  };
  plans: Record<PlanName, PlanLimits>;
  /** Monthly ceiling for all free users together (estimated OpenAI cost). */
  freeTierMonthlyBudgetUsd: number;
  prices: Prices;
  quizSets: {
    maxQuestions: number;
    maxAgeMs: number;
  };
  /**
   * Time budget of POST /v1/quiz/question, which makes 2 to 4 model calls. The
   * extension aborts after 28 s and its service worker needs a response within
   * 30 s.
   */
  quizQuestionTime: {
    /** All model calls together; each call gets only what is left of it. */
    totalMs: number;
    /** A second attempt (question + check) starts only with at least this left. */
    minSecondAttemptMs: number;
  };
  /**
   * Time budget of POST /v1/summary, which makes 1 or 2 model calls (the summary
   * and its check). The extension aborts after 75 s.
   */
  summaryTime: {
    /** Both model calls together; each call gets only what is left of it. */
    totalMs: number;
    /** The check starts only with at least this left. */
    minCheckMs: number;
  };
  /**
   * Requests per window (fixed window per key, in memory; see rateLimit.ts).
   * Normal use is ~2 transcription uploads a minute plus retries and a few
   * feature calls, so the per-user limit leaves wide headroom.
   */
  rateLimits: {
    windowMs: number;
    /** Every secured /v1 request, per signed-in user. */
    perUser: number;
    /** POST /v1/auth/google, per client IP (a campus may share one IP). */
    signInPerIp: number;
    /** Requests that fail authentication, per client IP. */
    unauthenticatedPerIp: number;
  };
  /** Sends OpenAI a hashed per-user, per-feature `prompt_cache_key`. */
  promptCacheKeyEnabled: boolean;
  models: {
    chat: string;
    transcribe: string;
  };
  features: {
    ask: ReasoningSettings;
    summary: ReasoningSettings;
    /** Checks each generated summary before it is returned. */
    summaryCheck: ReasoningSettings;
    quizTopics: ReasoningSettings;
    quizQuestion: ReasoningSettings;
    /** Checks each generated quiz question before it is returned. */
    quizCheck: ReasoningSettings;
    board: ReasoningSettings;
  };
  board: {
    /**
     * Default image detail for POST /v1/board; ?detail= overrides it
     * (used by scripts/board-test.mjs to compare quality and cost).
     */
    imageDetail: ImageDetail;
  };
  limits: {
    /** Whole JSON request body, checked before parsing. */
    maxJsonBodyBytes: number;
    /**
     * 200,000 chars is about 6 hours of Hebrew at a slow speaker's pace
     * (~32,000 chars/hour, ~2.6 chars/token, measured in step 1b); less
     * for fast speakers.
     */
    maxTranscriptChars: number;
    maxQuestionChars: number;
    maxTopicChars: number;
    maxPreviousQuestions: number;
    maxPreviousQuestionChars: number;
    /** One audio chunk. 30 s of 16 kHz mono 16-bit PCM is ~960 KB. */
    maxAudioBytes: number;
    maxAudioSeconds: number;
    /**
     * POST /v1/board: decoded image size, and the text of earlier frames
     * sent so the model returns only what is new.
     */
    maxBoardImageBytes: number;
    maxBoardPreviousTextChars: number;
    /** POST /v1/auth/google. Google ID tokens are ~1-1.5 KB. */
    maxAuthBodyBytes: number;
    maxIdTokenChars: number;
    minNonceChars: number;
    maxNonceChars: number;
  };
}

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];

  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number.parseInt(raw, 10);

  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}".`);
  }

  return value;
}

function readPositiveNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];

  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number(raw);

  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}".`);
  }

  return value;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();

  if (raw === undefined || raw === "") {
    return fallback;
  }

  if (raw === "true" || raw === "1") {
    return true;
  }

  if (raw === "false" || raw === "0") {
    return false;
  }

  throw new Error(`${name} must be true or false, got "${env[name]}".`);
}

/** Exported for scripts/set-plan.mjs, which needs only the database settings. */
export function readDatabaseSsl(env: NodeJS.ProcessEnv): ServerConfig["database"]["ssl"] {
  const raw = env.DATABASE_SSL?.trim().toLowerCase();

  if (!raw || raw === "false" || raw === "0") {
    return false;
  }

  if (raw === "true" || raw === "1") {
    return "verify";
  }

  if (raw === "no-verify") {
    return "no-verify";
  }

  throw new Error(`DATABASE_SSL must be true, false or no-verify, got "${env.DATABASE_SSL}".`);
}

function readChoice<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  choices: readonly T[],
  fallback: T,
): T {
  const raw = env[name]?.trim().toLowerCase();

  if (raw === undefined || raw === "") {
    return fallback;
  }

  if (!(choices as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of ${choices.join(", ")}, got "${env[name]}".`);
  }

  return raw as T;
}

function readRequired(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable ${name}.`);
  }

  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const devAuthToken = env.DEV_AUTH_TOKEN?.trim() || null;

  if (devAuthToken !== null && devAuthToken.length < 32) {
    throw new Error("DEV_AUTH_TOKEN must be at least 32 characters long.");
  }

  return {
    port: readInt(env, "PORT", 3000),
    host: env.HOST?.trim() || "0.0.0.0",
    openaiApiKey: readRequired(env, "OPENAI_API_KEY"),
    devAuthToken,
    auth: {
      googleClientId: readRequired(env, "GOOGLE_CLIENT_ID"),
      sessionTtlMs: readInt(env, "SESSION_TTL_DAYS", 30) * 24 * 60 * 60 * 1000,
    },
    openaiTimeoutMs: readInt(env, "OPENAI_TIMEOUT_MS", 60000),
    database: {
      url: readRequired(env, "DATABASE_URL"),
      ssl: readDatabaseSsl(env),
      poolMax: readInt(env, "DATABASE_POOL_MAX", 10),
    },
    plans: {
      free: {
        dailyAudioSeconds: readInt(env, "FREE_DAILY_AUDIO_MINUTES", 60) * 60,
        dailyAiActions: readInt(env, "FREE_DAILY_AI_ACTIONS", 15),
        dailyBoardFrames: readInt(env, "FREE_DAILY_BOARD_FRAMES", 300),
        countsTowardFreeTierBudget: true,
      },
      // Fixed values: still a cap on the OpenAI bill, but far above real use.
      tester: {
        dailyAudioSeconds: 1440 * 60,
        dailyAiActions: 500,
        dailyBoardFrames: 5000,
        countsTowardFreeTierBudget: false,
      },
    },
    freeTierMonthlyBudgetUsd: readPositiveNumber(env, "FREE_TIER_MONTHLY_BUDGET_USD", 50),
    prices: {
      transcribePerMinute: 0.0045,
      chatInputPerMillion: 0.1,
      chatCachedInputPerMillion: 0.01,
      chatOutputPerMillion: 0.5,
    },
    quizSets: {
      // A quiz set is one AI action: topics + up to 5 questions.
      maxQuestions: 5,
      maxAgeMs: 2 * 60 * 60 * 1000,
    },
    quizQuestionTime: {
      totalMs: 24_000,
      minSecondAttemptMs: 12_000,
    },
    summaryTime: {
      totalMs: 65_000,
      minCheckMs: 10_000,
    },
    rateLimits: {
      windowMs: 60_000,
      perUser: readInt(env, "RATE_LIMIT_PER_USER_PER_MINUTE", 60),
      signInPerIp: readInt(env, "RATE_LIMIT_SIGN_IN_PER_IP_PER_MINUTE", 20),
      unauthenticatedPerIp: readInt(env, "RATE_LIMIT_UNAUTHENTICATED_PER_IP_PER_MINUTE", 60),
    },
    promptCacheKeyEnabled: readBoolean(env, "PROMPT_CACHE_KEY_ENABLED", true),
    models: {
      chat: env.CHAT_MODEL?.trim() || "gpt-6-luna",
      transcribe: env.TRANSCRIBE_MODEL?.trim() || "gpt-transcribe",
    },
    features: {
      ask: { effort: "low", maxCompletionTokens: 2000 },
      summary: {
        effort: readChoice(
          env,
          "SUMMARY_REASONING_EFFORT",
          ["none", "low", "medium", "high"] as const,
          "medium",
        ),
        maxCompletionTokens: 8000,
      },
      summaryCheck: {
        effort: readChoice(
          env,
          "SUMMARY_CHECK_REASONING_EFFORT",
          ["none", "low", "medium", "high"] as const,
          "medium",
        ),
        // Reasoning over a whole summary and transcript, plus the list of
        // claims and the corrected lines.
        maxCompletionTokens: 8000,
      },
      quizTopics: { effort: "none", maxCompletionTokens: 600 },
      quizQuestion: { effort: "low", maxCompletionTokens: 2000 },
      quizCheck: {
        effort: readChoice(
          env,
          "QUIZ_CHECK_REASONING_EFFORT",
          ["none", "low", "medium", "high"] as const,
          "medium",
        ),
        maxCompletionTokens: 4000,
      },
      board: {
        effort: readChoice(
          env,
          "BOARD_REASONING_EFFORT",
          ["none", "low", "medium", "high"] as const,
          "low",
        ),
        maxCompletionTokens: readInt(env, "BOARD_MAX_COMPLETION_TOKENS", 2000),
      },
    },
    board: {
      imageDetail: readChoice(env, "BOARD_IMAGE_DETAIL", ["low", "high", "auto"] as const, "high"),
    },
    limits: {
      maxJsonBodyBytes: 1024 * 1024,
      maxTranscriptChars: readInt(env, "MAX_TRANSCRIPT_CHARS", 200000),
      maxQuestionChars: 2000,
      maxTopicChars: 200,
      maxPreviousQuestions: 20,
      maxPreviousQuestionChars: 1000,
      maxAudioBytes: 1024 * 1024,
      maxAudioSeconds: readInt(env, "MAX_AUDIO_SECONDS", 30),
      maxBoardImageBytes: 600 * 1024,
      maxBoardPreviousTextChars: 4000,
      maxAuthBodyBytes: 8 * 1024,
      maxIdTokenChars: 4096,
      minNonceChars: 16,
      maxNonceChars: 128,
    },
  };
}
