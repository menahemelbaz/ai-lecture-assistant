import type {
    AiProviders,
    AiResult,
    ChatRequest,
    ChatUsage,
} from "../src/ai.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";

export const TEST_TOKEN = "t".repeat(40);

export const AUTH = { authorization: `Bearer ${TEST_TOKEN}` };

// Builds a mono 16-bit PCM WAV like src/offscreen/wavEncoder.ts does.
export function makeWav(seconds: number, sampleRate = 16000): Buffer {
    const dataBytes = Math.round(seconds * sampleRate) * 2;
    const buffer = Buffer.alloc(44 + dataBytes);

    buffer.write("RIFF", 0, "ascii");
    buffer.writeUInt32LE(36 + dataBytes, 4);
    buffer.write("WAVE", 8, "ascii");
    buffer.write("fmt ", 12, "ascii");
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20); // PCM
    buffer.writeUInt16LE(1, 22); // mono
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write("data", 36, "ascii");
    buffer.writeUInt32LE(dataBytes, 40);

    return buffer;
}

export interface FakeAi extends AiProviders {
    chatCalls: ChatRequest[];
    transcribeCalls: Buffer[];
}

type ChatReply = AiResult<{ text: string; usage: ChatUsage | null }>;

export function makeFakeAi(options: {
    chatText?: string | ((request: ChatRequest) => string);
    chatResult?: ChatReply;
    chatUsage?: ChatUsage;
    transcriptText?: string;
    transcribeResult?: AiResult<{ text: string }>;
} = {}): FakeAi {
    const chatCalls: ChatRequest[] = [];
    const transcribeCalls: Buffer[] = [];

    return {
        chatCalls,
        transcribeCalls,
        chat: {
            model: "fake-chat",
            async complete(request) {
                chatCalls.push(request);

                if (options.chatResult) {
                    return options.chatResult;
                }

                const text =
                    typeof options.chatText === "function"
                        ? options.chatText(request)
                        : options.chatText ?? "fake answer";

                return { ok: true, data: { text, usage: options.chatUsage ?? null } };
            },
        },
        transcription: {
            model: "fake-transcribe",
            async transcribe(wav) {
                transcribeCalls.push(wav);

                if (options.transcribeResult) {
                    return options.transcribeResult;
                }

                return { ok: true, data: { text: options.transcriptText ?? "שלום" } };
            },
        },
    };
}

export const TEST_ENV = {
    OPENAI_API_KEY: "sk-test",
    DEV_AUTH_TOKEN: TEST_TOKEN,
    DATABASE_URL: "postgres://unused-in-route-tests",
};

export function makeApp(
    ai: FakeAi,
    env: Record<string, string> = {},
    options: { store?: MemoryUsageStore; now?: () => Date } = {}
) {
    const config = loadConfig({ ...TEST_ENV, ...env });

    return buildApp({
        config,
        ai,
        store: options.store ?? new MemoryUsageStore(),
        now: options.now,
        logger: false,
    });
}

// The users.id the dev token maps to.
export async function devUserId(store: MemoryUsageStore): Promise<string> {
    return (await store.findOrCreateUser("dev")).id;
}

// A clock the test can move.
export function makeClock(iso: string) {
    let current = new Date(iso);
    return {
        now: () => current,
        set: (next: string) => {
            current = new Date(next);
        },
        advanceMs: (ms: number) => {
            current = new Date(current.getTime() + ms);
        },
    };
}
