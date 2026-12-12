// Sends audio packets to the server for transcription, one at a time and in
// order, and passes the text to the background.
//
// Every packet carries the lecture session it was recorded for. Packets and
// results of a session that is no longer active are dropped here, and the
// background checks the id again before storing any text.

import { buildWavBuffer, type BufferedAudioPacket } from "./wavEncoder.js";
import { sendToBackground } from "./backgroundMessages.js";
import { ServerApi } from "./serverApi.js";

// Packets waiting behind the current upload (about 5 minutes of audio). When
// uploads fall further behind, the oldest audio is dropped.
const MAX_QUEUED_PACKETS = 10;

const RETRY_DELAYS_MS = [2_000, 6_000];

const RETRYABLE_KINDS: ReadonlySet<ServerErrorKind> = new Set<ServerErrorKind>([
    "service_busy",
    "timeout",
    "upstream_failed",
    "network",
]);

// A rate-limited chunk waits as long as the server asks (default 10 s, at most
// 60 s) and is sent again, up to 3 times. Packets that arrive meanwhile wait in
// the queue, whose cap still applies.
const RATE_LIMIT_DEFAULT_WAIT_MS = 10_000;
const RATE_LIMIT_MAX_WAIT_MS = 60_000;
const MAX_RATE_LIMIT_RETRIES = 3;

// Used if a quota error arrives without a usable reset time.
const FALLBACK_BLOCK_MS = 15 * 60 * 1000;

interface QueuedPacket {
    packet: BufferedAudioPacket;
    sampleRate: number;
    lectureSessionId: string;
}

let activeSessionId: string | null = null;
let queue: QueuedPacket[] = [];
let worker: Promise<void> | null = null;
let currentUpload: AbortController | null = null;
// Ends the wait before a retry early (the lecture session changed).
let endRetryWait: (() => void) | null = null;

// Set while the user's quota is used up: new audio is dropped until then.
let uploadBlock: { failure: ServerFailure; until: number } | null = null;

// Switches to a lecture session (null: none). Unsent audio of the previous
// session is dropped and its running upload is cancelled.
function setActiveSession(lectureSessionId: string | null): void {
    if (lectureSessionId === activeSessionId) {
        return;
    }

    activeSessionId = lectureSessionId;
    queue = [];
    currentUpload?.abort();
    endRetryWait?.();
}

// Waits before a retry; a session change ends the wait at once.
function waitBeforeRetry(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const done = (): void => {
            clearTimeout(timeoutId);
            endRetryWait = null;
            resolve();
        };
        const timeoutId = setTimeout(done, ms);

        endRetryWait = done;
    });
}

function rateLimitWaitMs(retryAfterSeconds: number | undefined): number {
    return retryAfterSeconds === undefined
        ? RATE_LIMIT_DEFAULT_WAIT_MS
        : Math.min(retryAfterSeconds * 1000, RATE_LIMIT_MAX_WAIT_MS);
}

// Tells the background about a failure so it can inform the user.
async function reportFailure(failure: ServerFailure): Promise<void> {
    console.warn(`Transcription failed: ${failure.errorKind}`);

    await sendToBackground({
        type: "TRANSCRIPTION_ERROR",
        errorKind: failure.errorKind,
        resetsAt: failure.resetsAt,
        quota: failure.quota,
    });
}

// One packet with its retries. Returns null if the lecture session ended or
// changed in the meantime. Rate-limit retries are counted apart from the
// retries for other temporary failures.
async function transcribe(item: QueuedPacket): Promise<ServerResult<string> | null> {
    const wav = buildWavBuffer(item.packet, item.sampleRate);
    let attempt = 0;
    let rateLimitRetries = 0;

    for (;;) {
        const controller = new AbortController();
        currentUpload = controller;

        const result = await ServerApi.transcribe(wav, controller.signal);

        currentUpload = null;

        if (item.lectureSessionId !== activeSessionId) {
            return null;
        }

        if (result.ok) {
            return result;
        }

        let delayMs: number;

        if (result.errorKind === "rate_limited") {
            if (rateLimitRetries >= MAX_RATE_LIMIT_RETRIES) {
                return result;
            }

            rateLimitRetries += 1;
            delayMs = rateLimitWaitMs(result.retryAfterSeconds);
        } else if (RETRYABLE_KINDS.has(result.errorKind) && attempt < RETRY_DELAYS_MS.length) {
            delayMs = RETRY_DELAYS_MS[attempt];
            attempt += 1;
        } else {
            return result;
        }

        await waitBeforeRetry(delayMs);

        if (item.lectureSessionId !== activeSessionId) {
            return null;
        }
    }
}

async function processPacket(item: QueuedPacket): Promise<void> {
    if (uploadBlock) {
        if (Date.now() < uploadBlock.until) {
            await reportFailure(uploadBlock.failure);
            return;
        }

        uploadBlock = null;
    }

    const result = await transcribe(item);

    if (!result) {
        return;
    }

    if (result.ok) {
        // Sent even without text: it tells the background that transcription
        // works again. Awaited, so a flush returns only after the text is stored.
        await sendToBackground({
            type: "TRANSCRIPT_CHUNK",
            text: result.data.trim(),
            lectureSessionId: item.lectureSessionId,
        });
        return;
    }

    if (result.errorKind === "quota_exceeded" || result.errorKind === "free_tier_paused") {
        const resetsAt = Date.parse(result.resetsAt ?? "");

        uploadBlock = {
            failure: result,
            until: Number.isFinite(resetsAt) ? resetsAt : Date.now() + FALLBACK_BLOCK_MS,
        };
        queue = [];
    } else if (result.errorKind === "not_signed_in") {
        // Audio is not kept for later. The next new packet asks for the session
        // token once, so uploads resume by themselves after a sign-in.
        queue = [];
    }

    await reportFailure(result);
}

async function drainQueue(): Promise<void> {
    for (let item = queue.shift(); item; item = queue.shift()) {
        try {
            await processPacket(item);
        } catch (error) {
            console.error("Offscreen transcription error:", error);
        }
    }

    worker = null;
}

function queueUpload(
    packet: BufferedAudioPacket,
    sampleRate: number,
    lectureSessionId: string
): void {
    if (lectureSessionId !== activeSessionId) {
        return;
    }

    queue.push({ packet, sampleRate, lectureSessionId });

    if (queue.length > MAX_QUEUED_PACKETS) {
        queue.shift();
        console.warn("Uploads are falling behind; dropped the oldest audio.");
    }

    worker ??= drainQueue();
}

// Waits until everything queued has been transcribed, at most `timeoutMs`.
async function waitForPendingUploads(timeoutMs: number): Promise<void> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    await Promise.race([
        worker ?? Promise.resolve(),
        new Promise<void>((resolve) => {
            timeoutId = setTimeout(resolve, timeoutMs);
        }),
    ]);

    clearTimeout(timeoutId);
}

// The user signed in or out: the quota of the previous account is irrelevant.
function clearUploadBlock(): void {
    uploadBlock = null;
}

export const StreamUploader = {
    setActiveSession,
    queueUpload,
    waitForPendingUploads,
    clearUploadBlock,
};
