// Sends audio packets to the server for transcription, one at a time and in
// order, and passes the text to the background.
//
// Every packet carries the lecture session it was recorded for. Packets and
// results of a session that is no longer active are dropped here, and the
// background checks the id again before storing any text.
import { buildWavBuffer } from "./wavEncoder.js";
import { sendToBackground } from "./backgroundMessages.js";
import { ServerApi } from "./serverApi.js";
/**
 * Packets waiting behind the current upload (about 5 minutes of audio). When
 * uploads fall further behind, the oldest audio is dropped.
 */
const MAX_QUEUED_PACKETS = 10;
const RETRY_DELAYS_MS = [2000, 6000];
const RETRYABLE_KINDS = new Set([
    "service_busy",
    "timeout",
    "upstream_failed",
    "network",
]);
/**
 * A rate-limited chunk waits as long as the server asks (default 10 s, at most
 * 60 s) and is sent again, up to 3 times. Packets that arrive meanwhile wait in
 * the queue, whose cap still applies.
 */
const RATE_LIMIT_DEFAULT_WAIT_MS = 10000;
const RATE_LIMIT_MAX_WAIT_MS = 60000;
const MAX_RATE_LIMIT_RETRIES = 3;
/** Used if a quota error arrives without a usable reset time. */
const FALLBACK_BLOCK_MS = 15 * 60 * 1000;
let activeSessionId = null;
let queue = [];
let worker = null;
let currentUpload = null;
/** Ends the wait before a retry early (the lecture session changed). */
let endRetryWait = null;
/** Set while the user's quota is used up: new audio is dropped until then. */
let uploadBlock = null;
/**
 * Switches to a lecture session (null: none). Unsent audio of the previous
 * session is dropped and its running upload is cancelled.
 */
function setActiveSession(lectureSessionId) {
    if (lectureSessionId === activeSessionId) {
        return;
    }
    activeSessionId = lectureSessionId;
    queue = [];
    currentUpload?.abort();
    endRetryWait?.();
}
/** Waits before a retry; a session change ends the wait at once. */
function waitBeforeRetry(ms) {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timeoutId);
            endRetryWait = null;
            resolve();
        };
        const timeoutId = setTimeout(done, ms);
        endRetryWait = done;
    });
}
function rateLimitWaitMs(retryAfterSeconds) {
    return retryAfterSeconds === undefined
        ? RATE_LIMIT_DEFAULT_WAIT_MS
        : Math.min(retryAfterSeconds * 1000, RATE_LIMIT_MAX_WAIT_MS);
}
/** Tells the background about a failure so it can inform the user. */
async function reportFailure(failure) {
    console.warn(`Transcription failed: ${failure.errorKind}`);
    await sendToBackground({
        type: "TRANSCRIPTION_ERROR",
        errorKind: failure.errorKind,
        resetsAt: failure.resetsAt,
        quota: failure.quota,
    });
}
/**
 * One packet with its retries. Returns null if the lecture session ended or
 * changed in the meantime. Rate-limit retries are counted apart from the
 * retries for other temporary failures.
 */
async function transcribe(item) {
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
        let delayMs;
        if (result.errorKind === "rate_limited") {
            if (rateLimitRetries >= MAX_RATE_LIMIT_RETRIES) {
                return result;
            }
            rateLimitRetries += 1;
            delayMs = rateLimitWaitMs(result.retryAfterSeconds);
        }
        else if (RETRYABLE_KINDS.has(result.errorKind) && attempt < RETRY_DELAYS_MS.length) {
            delayMs = RETRY_DELAYS_MS[attempt];
            attempt += 1;
        }
        else {
            return result;
        }
        await waitBeforeRetry(delayMs);
        if (item.lectureSessionId !== activeSessionId) {
            return null;
        }
    }
}
async function processPacket(item) {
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
    }
    else if (result.errorKind === "not_signed_in") {
        // Audio is not kept for later. The next new packet asks for the session
        // token once, so uploads resume by themselves after a sign-in.
        queue = [];
    }
    await reportFailure(result);
}
async function drainQueue() {
    for (let item = queue.shift(); item; item = queue.shift()) {
        try {
            await processPacket(item);
        }
        catch (error) {
            console.error("Offscreen transcription error:", error);
        }
    }
    worker = null;
}
function queueUpload(packet, sampleRate, lectureSessionId) {
    if (lectureSessionId !== activeSessionId) {
        return;
    }
    queue.push({ packet, sampleRate, lectureSessionId });
    if (queue.length > MAX_QUEUED_PACKETS) {
        queue.shift();
        console.warn("Uploads are falling behind; dropped the oldest audio.");
    }
    worker ?? (worker = drainQueue());
}
/** Waits until everything queued has been transcribed, at most `timeoutMs`. */
async function waitForPendingUploads(timeoutMs) {
    let timeoutId;
    await Promise.race([
        worker ?? Promise.resolve(),
        new Promise((resolve) => {
            timeoutId = setTimeout(resolve, timeoutMs);
        }),
    ]);
    clearTimeout(timeoutId);
}
/** The user signed in or out: the quota of the previous account is irrelevant. */
function clearUploadBlock() {
    uploadBlock = null;
}
export const StreamUploader = {
    setActiveSession,
    queueUpload,
    waitForPendingUploads,
    clearUploadBlock,
};
