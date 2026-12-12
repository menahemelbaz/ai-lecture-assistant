// Sends audio packets to the server for transcription, one at a time and in
// order, and passes the text to the background.
//
// Every packet carries the lecture session it was recorded for. Packets and
// results of a session that is no longer active are dropped here, and the
// background checks the id again before storing any text.
import { buildWavBuffer } from "./wavEncoder.js";
import { sendToBackground } from "./backgroundMessages.js";
import { ServerApi } from "./serverApi.js";
// Packets waiting behind the current upload (about 5 minutes of audio). When
// uploads fall further behind, the oldest audio is dropped.
const MAX_QUEUED_PACKETS = 10;
const RETRY_DELAYS_MS = [2000, 6000];
const RETRYABLE_KINDS = new Set([
    "service_busy",
    "timeout",
    "upstream_failed",
    "network",
]);
// Used if a quota error arrives without a usable reset time.
const FALLBACK_BLOCK_MS = 15 * 60 * 1000;
let activeSessionId = null;
let queue = [];
let worker = null;
let currentUpload = null;
// Set while the user's quota is used up: new audio is dropped until then.
let uploadBlock = null;
// Switches to a lecture session (null: none). Unsent audio of the previous
// session is dropped and its running upload is cancelled.
function setActiveSession(lectureSessionId) {
    if (lectureSessionId === activeSessionId) {
        return;
    }
    activeSessionId = lectureSessionId;
    queue = [];
    currentUpload?.abort();
}
// Tells the background about a failure so it can inform the user.
async function reportFailure(failure) {
    console.warn(`Transcription failed: ${failure.errorKind}`);
    await sendToBackground({
        type: "TRANSCRIPTION_ERROR",
        errorKind: failure.errorKind,
        resetsAt: failure.resetsAt,
        quota: failure.quota,
    });
}
// One packet with its retries. Returns null if the lecture session ended or
// changed in the meantime.
async function transcribe(item) {
    const wav = buildWavBuffer(item.packet, item.sampleRate);
    for (let attempt = 0;; attempt += 1) {
        const controller = new AbortController();
        currentUpload = controller;
        const result = await ServerApi.transcribe(wav, controller.signal);
        currentUpload = null;
        if (item.lectureSessionId !== activeSessionId) {
            return null;
        }
        if (result.ok ||
            !RETRYABLE_KINDS.has(result.errorKind) ||
            attempt >= RETRY_DELAYS_MS.length) {
            return result;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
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
// Waits until everything queued has been transcribed, at most `timeoutMs`.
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
// The user signed in or out: the quota of the previous account is irrelevant.
function clearUploadBlock() {
    uploadBlock = null;
}
export const StreamUploader = {
    setActiveSession,
    queueUpload,
    waitForPendingUploads,
    clearUploadBlock,
};
