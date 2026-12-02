// Server configuration, read once from environment variables at startup.
//
// Every limit that protects the OpenAI bill lives here so it can be tuned on
// the hosting platform without a code change or an extension release.

export interface ReasoningSettings {
    // Passed to OpenAI as `reasoning_effort`. Low effort keeps answers fast and
    // avoids paying for reasoning tokens the features don't need.
    effort: "none" | "low" | "medium" | "high";
    // Upper bound on output tokens (including reasoning tokens) per request.
    maxCompletionTokens: number;
}

export interface ServerConfig {
    port: number;
    host: string;
    openaiApiKey: string;
    devAuthToken: string;
    openaiTimeoutMs: number;
    models: {
        chat: string;
        transcribe: string;
    };
    features: {
        ask: ReasoningSettings;
        summary: ReasoningSettings;
        quizTopics: ReasoningSettings;
        quizQuestion: ReasoningSettings;
    };
    limits: {
        // Whole JSON request body, checked before parsing.
        maxJsonBodyBytes: number;
        // About 4 hours of Hebrew lecture. Calibrate against real transcripts.
        maxTranscriptChars: number;
        maxQuestionChars: number;
        maxTopicChars: number;
        maxPreviousQuestions: number;
        maxPreviousQuestionChars: number;
        // One audio chunk. 30 s of 16 kHz mono 16-bit PCM is ~960 KB.
        maxAudioBytes: number;
        maxAudioSeconds: number;
    };
}

function readInt(
    env: NodeJS.ProcessEnv,
    name: string,
    fallback: number
): number {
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

function readRequired(env: NodeJS.ProcessEnv, name: string): string {
    const value = env[name]?.trim();

    if (!value) {
        throw new Error(`Missing required environment variable ${name}.`);
    }

    return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
    const devAuthToken = readRequired(env, "DEV_AUTH_TOKEN");

    if (devAuthToken.length < 32) {
        throw new Error("DEV_AUTH_TOKEN must be at least 32 characters long.");
    }

    return {
        port: readInt(env, "PORT", 3000),
        host: env.HOST?.trim() || "0.0.0.0",
        openaiApiKey: readRequired(env, "OPENAI_API_KEY"),
        devAuthToken,
        openaiTimeoutMs: readInt(env, "OPENAI_TIMEOUT_MS", 60000),
        models: {
            chat: env.CHAT_MODEL?.trim() || "gpt-6-luna",
            transcribe: env.TRANSCRIBE_MODEL?.trim() || "gpt-transcribe",
        },
        features: {
            ask: { effort: "low", maxCompletionTokens: 2000 },
            summary: { effort: "low", maxCompletionTokens: 6000 },
            quizTopics: { effort: "none", maxCompletionTokens: 600 },
            quizQuestion: { effort: "low", maxCompletionTokens: 2000 },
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
        },
    };
}
