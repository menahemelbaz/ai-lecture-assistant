import type { AiProviders, AiResult, ChatMessage, ChatRequest, ChatUsage } from "../src/ai.js";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { createGoogleTokenVerifier, type GoogleTokenVerifier } from "../src/google.js";

export const TEST_TOKEN = "t".repeat(40);

export const AUTH = { authorization: `Bearer ${TEST_TOKEN}` };

/** Builds a mono 16-bit PCM WAV like src/offscreen/wavEncoder.ts does. */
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

/** The text of a message: its string content, or its text parts joined. */
export function textOf(message: ChatMessage): string {
  return typeof message.content === "string"
    ? message.content
    : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

/** Whether a chat request is the check of a quiz question (not its generation). */
export function isQuizCheck(request: ChatRequest): boolean {
  return textOf(request.messages[0]).includes("You check a multiple-choice question");
}

/** The check model's reply; the default accepts VALID_QUESTION of the quiz tests. */
export function quizCheckReply(correctOptions: number[] = [1], consistentWithLecture = true) {
  return JSON.stringify({ correctOptions, consistentWithLecture });
}

/** Whether a chat request is the check of a summary (not its generation). */
export function isSummaryCheck(request: ChatRequest): boolean {
  return textOf(request.messages[0]).includes("You check a study sheet");
}

/** The summary check model's reply; by default no errors, and no claims field. */
export function summaryCheckReply(
  corrections: { line: number; text: string }[] = [],
  claims?: unknown,
) {
  return JSON.stringify({ claims, corrections });
}

export interface FakeAi extends AiProviders {
  chatCalls: ChatRequest[];
  transcribeCalls: Buffer[];
}

type ChatReply = AiResult<{ text: string; usage: ChatUsage | null }>;

export function makeFakeAi(
  options: {
    chatText?: string | ((request: ChatRequest) => string);
    /** A fixed reply, or one per request (undefined = use chatText). */
    chatResult?: ChatReply | ((request: ChatRequest) => ChatReply | undefined);
    chatUsage?: ChatUsage;
    transcriptText?: string;
    transcribeResult?: AiResult<{ text: string }>;
  } = {},
): FakeAi {
  const chatCalls: ChatRequest[] = [];
  const transcribeCalls: Buffer[] = [];

  return {
    chatCalls,
    transcribeCalls,
    chat: {
      model: "fake-chat",
      async complete(request) {
        chatCalls.push(request);

        const result =
          typeof options.chatResult === "function"
            ? options.chatResult(request)
            : options.chatResult;

        if (result) {
          return result;
        }

        const text =
          typeof options.chatText === "function"
            ? options.chatText(request)
            : (options.chatText ?? "fake answer");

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

export const TEST_GOOGLE_CLIENT_ID = "1234-test.apps.googleusercontent.com";

export const TEST_ENV = {
  OPENAI_API_KEY: "sk-test",
  DEV_AUTH_TOKEN: TEST_TOKEN,
  DATABASE_URL: "postgres://unused-in-route-tests",
  GOOGLE_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
};

/**
 * A locally generated key pair stands in for Google's signing keys: tests
 * never call Google.
 */
const googleKeyPair = await generateKeyPair("RS256");
const googlePublicJwk = {
  ...(await exportJWK(googleKeyPair.publicKey)),
  kid: "test-key",
  alg: "RS256",
};
export const testGoogleKeys = createLocalJWKSet({ keys: [googlePublicJwk] });

/** A different key Google never published (bad-signature tests). */
export const strangerKey: CryptoKey = (await generateKeyPair("RS256")).privateKey;

export interface IdTokenOptions {
  sub?: string;
  email?: string;
  emailVerified?: unknown;
  nonce?: string;
  issuer?: string;
  audience?: string;
  /** Seconds since the epoch; defaults: issued now, valid 1 hour. */
  issuedAt?: number;
  expiresAt?: number;
  signingKey?: CryptoKey;
}

/** Signs an ID token shaped like Google's. */
export async function makeIdToken(options: IdTokenOptions = {}): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const issuedAt = options.issuedAt ?? nowSeconds;

  return new SignJWT({
    email: options.email ?? "student@example.com",
    email_verified: "emailVerified" in options ? options.emailVerified : true,
    nonce: options.nonce ?? TEST_NONCE,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key", typ: "JWT" })
    .setIssuer(options.issuer ?? "https://accounts.google.com")
    .setAudience(options.audience ?? TEST_GOOGLE_CLIENT_ID)
    .setSubject(options.sub ?? "109876543210")
    .setIssuedAt(issuedAt)
    .setExpirationTime(options.expiresAt ?? issuedAt + 3600)
    .sign(options.signingKey ?? googleKeyPair.privateKey);
}

export const TEST_NONCE = "n0nce-abcdefghijklmnopqrstuvwxyz";

export function makeTestGoogleVerifier(now?: () => Date): GoogleTokenVerifier {
  return createGoogleTokenVerifier({ clientId: TEST_GOOGLE_CLIENT_ID, keys: testGoogleKeys, now });
}

export function makeApp(
  ai: FakeAi,
  env: Record<string, string | undefined> = {},
  options: {
    store?: MemoryUsageStore;
    now?: () => Date;
    logger?: { write(line: string): void };
  } = {},
) {
  const config = loadConfig({ ...TEST_ENV, ...env });

  return buildApp({
    config,
    ai,
    store: options.store ?? new MemoryUsageStore(),
    googleVerifier: makeTestGoogleVerifier(options.now),
    now: options.now,
    logger: options.logger ?? false,
  });
}

/** The users.id the dev token maps to. */
export async function devUserId(store: MemoryUsageStore): Promise<string> {
  return (await store.findOrCreateUser("dev")).id;
}

/** A clock the test can move. */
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
