// Sends board frames to POST /v1/board, one at a time, and passes text that is
// new for this lecture session to the background, which adds it to the
// transcript. Board failures never show a banner and never affect audio.
//
// Never logged: the image or the text read from it.
import { sendToBackground } from "./backgroundMessages.js";
import { ServerApi } from "./serverApi.js";
/** The server's previousText limit (limits.maxBoardPreviousTextChars). */
const MAX_PREVIOUS_TEXT_CHARS = 4000;
/** Used if a quota error arrives without a usable reset time. */
const FALLBACK_BLOCK_MS = 15 * 60 * 1000;
let activeSessionId = null;
/** The upload running now, including the waiting frames it picks up after. */
let running = null;
/** Only the newest frame waits behind the running upload. */
let waiting = [];
/** At most this many frames wait (a flush may queue two that both matter). */
const MAX_WAITING_FRAMES = 2;
/** Board text added in this session, newest last (for previousText). */
let boardText = "";
/** Normalized texts already added in this session, with their chunk's video time. */
let addedTexts = new Map();
/** Readings in a row without content (the watcher backs off after a few). */
let emptyReadings = 0;
/** Set while the board_frames quota (or the free tier) is used up. */
let blockedUntil = 0;
/** Raised by stop(): a reading requested before it is discarded when it arrives. */
let generation = 0;
/** Switches to a lecture session (null: none); its board text starts empty. */
function setActiveSession(lectureSessionId) {
    if (lectureSessionId === activeSessionId) {
        return;
    }
    activeSessionId = lectureSessionId;
    waiting = [];
    boardText = "";
    addedTexts = new Map();
    emptyReadings = 0;
}
/**
 * Board capture was turned off: drop the waiting frames and discard the
 * reading of the upload already running (its request cannot be taken back).
 */
function stop() {
    generation += 1;
    waiting = [];
}
/** The user signed in or out: the previous account's quota no longer applies. */
function clearBlock() {
    blockedUntil = 0;
}
function isBlocked(now) {
    return now < blockedUntil;
}
function emptyReadingsInARow() {
    return emptyReadings;
}
/** Lowercase, single spaces: the form compared to find repeated text. */
function normalize(text) {
    return text.replace(/\s+/g, " ").trim().toLowerCase();
}
/** True if nothing is left once the [unclear...] markers are removed. */
function isOnlyUnclear(text) {
    return normalize(text.replace(/\[unclear[^\]]*\]/gi, " ")) === "";
}
function handleFailure(failure) {
    console.warn(`Board frame failed: ${failure.errorKind}`);
    if (failure.errorKind === "quota_exceeded" || failure.errorKind === "free_tier_paused") {
        const resetsAt = Date.parse(failure.resetsAt ?? "");
        blockedUntil = Number.isFinite(resetsAt) ? resetsAt : Date.now() + FALLBACK_BLOCK_MS;
        waiting = [];
    }
}
async function upload(frame) {
    if (frame.lectureSessionId !== activeSessionId) {
        return;
    }
    const startedIn = generation;
    if (isBlocked(Date.now())) {
        console.debug("Board frame dropped: the board quota is used up.");
        return;
    }
    const previousText = boardText.slice(-MAX_PREVIOUS_TEXT_CHARS).trim();
    const result = await ServerApi.board({
        image: frame.image,
        mimeType: "image/jpeg",
        ...(previousText ? { previousText } : {}),
    });
    if (frame.lectureSessionId !== activeSessionId || startedIn !== generation) {
        return;
    }
    if (!result.ok) {
        handleFailure(result);
        return;
    }
    const text = result.data.hasContent ? result.data.text.trim() : "";
    console.debug(`Board reading: kind ${result.data.kind}, ` +
        (text ? `${text.length} chars` : "no content") +
        `, ${emptyReadings + (text ? 0 : 1)} empty in a row`);
    if (!text) {
        emptyReadings += 1;
        frame.onReading?.(null);
        return;
    }
    emptyReadings = 0;
    const key = normalize(text);
    const addedAt = addedTexts.get(key);
    if (addedAt !== undefined || isOnlyUnclear(text)) {
        console.debug("Board text not added: repeated or unreadable.");
        frame.onReading?.(addedAt ?? null);
        return;
    }
    addedTexts.set(key, frame.videoTime);
    boardText = `${boardText}\n\n${text}`.slice(-MAX_PREVIOUS_TEXT_CHARS);
    // Awaited, so a flush returns only after the text is stored.
    await sendToBackground({
        type: "BOARD_TEXT",
        text,
        videoTime: frame.videoTime,
        lectureSessionId: frame.lectureSessionId,
    });
    frame.onReading?.(frame.videoTime);
}
async function run(first) {
    for (let frame = first; frame; frame = waiting.shift()) {
        try {
            await upload(frame);
        }
        catch (error) {
            console.warn("Board upload error:", error);
        }
    }
    running = null;
}
/**
 * Uploads now, or waits behind the running upload. A new frame replaces the
 * waiting ones; with `keepWaiting`, it waits after them instead (the flush's
 * frame from before a panel opened, then the current one).
 */
function queueFrame(frame, keepWaiting = false) {
    if (frame.lectureSessionId !== activeSessionId) {
        return;
    }
    if (running) {
        waiting = keepWaiting ? [...waiting, frame].slice(-MAX_WAITING_FRAMES) : [frame];
        return;
    }
    running = run(frame);
}
/** Resolves when no board upload is running or waiting, or after `timeoutMs`. */
async function waitForIdle(timeoutMs) {
    if (!running) {
        return;
    }
    let timeoutId;
    await Promise.race([
        running,
        new Promise((resolve) => {
            timeoutId = setTimeout(resolve, timeoutMs);
        }),
    ]);
    clearTimeout(timeoutId);
}
export const BoardUploader = {
    setActiveSession,
    stop,
    clearBlock,
    isBlocked,
    emptyReadingsInARow,
    queueFrame,
    waitForIdle,
};
