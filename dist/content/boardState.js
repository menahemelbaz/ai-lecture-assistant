"use strict";
// Board capture (2.1.0): reports where the recorded video is on the page and
// how it plays, so the offscreen document can crop the tab's frames to it.
// Runs only while the background says board capture is on (top frame only).
/**
 * How often the state is sent (the offscreen check interval). Also while
 * paused, so the extension UI rectangles stay current for the board flush
 * before an AI request.
 */
const BOARD_STATE_INTERVAL_MS = 2500;
/** Scroll and resize fire often; their reports are combined over this delay. */
const BOARD_STATE_SETTLE_MS = 250;
/** While a panel is dragged, its position is reported at most this often. */
const BOARD_STATE_DRAG_MS = 200;
/**
 * The extension's own visible UI: the round main button, the three action
 * buttons, the side panels and the error banner. Where it is drawn over the
 * video, the offscreen document paints the frame black, so it is never sent
 * or compared. The elements themselves, not their wrappers: the wrapper of
 * the main button keeps its box while the button inside is hidden.
 */
const EXTENSION_UI_SELECTOR = "#wrapper-main-button .main-button, #secondary-buttons .lecture-action-button, " +
    ".la-panel, #lecture-capture-error";
/** The side panels (chat, summary, quiz); every other UI element is a "control". */
const PANEL_SELECTOR = ".la-panel";
/** Most UI rectangles sent per report; the background's cap (MAX_BOARD_UI_RECTS) matches. */
const MAX_UI_RECTS = 10;
let boardVideo = null;
/** Dev only (boardDebugFrames): log what is masked. */
let boardDebug = false;
let boardTimerId = null;
let boardSettleTimerId = null;
let boardDragTimerId = null;
/** The panel moved again since the last throttled report. */
let boardDragMoved = false;
/**
 * The snapshot a panel is waiting for. Until it is done no other state is sent:
 * it would be newer than the snapshot, but still without the panel.
 */
let pendingSnapshot = null;
/** Removes every listener added for the tracked video. */
let boardListeners = null;
/**
 * The part of the element showing the picture. Videos letterbox by default
 * (object-fit: contain), so black bars are left out.
 */
function getPictureRect(video) {
    const box = video.getBoundingClientRect();
    const fit = getComputedStyle(video).objectFit;
    if (fit !== "contain" || video.videoWidth === 0 || video.videoHeight === 0) {
        return { x: box.x, y: box.y, width: box.width, height: box.height };
    }
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    return {
        x: box.x + (box.width - width) / 2,
        y: box.y + (box.height - height) / 2,
        width,
        height,
    };
}
function clipToViewport(rect) {
    const left = Math.max(0, rect.x);
    const top = Math.max(0, rect.y);
    const right = Math.min(window.innerWidth, rect.x + rect.width);
    const bottom = Math.min(window.innerHeight, rect.y + rect.height);
    return {
        x: left,
        y: top,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
    };
}
/** The part of `rect` inside `area`, or null if they do not overlap. */
function intersect(rect, area) {
    const left = Math.max(rect.x, area.x);
    const top = Math.max(rect.y, area.y);
    const right = Math.min(rect.x + rect.width, area.x + area.width);
    const bottom = Math.min(rect.y + rect.height, area.y + area.height);
    return right > left && bottom > top
        ? { x: left, y: top, width: right - left, height: bottom - top }
        : null;
}
/**
 * Whether the element is painted: neither it nor any ancestor has display
 * none or opacity 0, and it is not visibility hidden. Uses checkVisibility
 * (Chrome 121+), else walks the ancestors. Opacity is ignored for panels: their
 * opening animation starts at 0, and they must be masked from the first moment.
 */
function isRendered(element) {
    const checkOpacity = !element.matches(PANEL_SELECTOR);
    if (typeof element.checkVisibility === "function") {
        return element.checkVisibility({ checkOpacity, checkVisibilityCSS: true });
    }
    const { visibility } = getComputedStyle(element);
    if (visibility === "hidden" || visibility === "collapse") {
        return false;
    }
    for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === "none" || (checkOpacity && Number(style.opacity) === 0)) {
            return false;
        }
    }
    return true;
}
/** "tag#id.class1.class2", for the dev log. */
function describeElement(element) {
    const id = element.id ? `#${element.id}` : "";
    const classes = Array.from(element.classList)
        .map((name) => `.${name}`)
        .join("");
    return `${element.tagName.toLowerCase()}${id}${classes}`;
}
/**
 * The extension's own UI drawn over the given area, clipped to it. In element
 * fullscreen only the fullscreen element and its contents are rendered, so
 * UI outside it is ignored.
 */
function extensionUiRects(area) {
    const fullscreenElement = document.fullscreenElement;
    const rects = [];
    for (const element of Array.from(document.querySelectorAll(EXTENSION_UI_SELECTOR))) {
        if (fullscreenElement && !fullscreenElement.contains(element)) {
            continue;
        }
        const box = element.getBoundingClientRect();
        const covered = box.width > 0 && box.height > 0 && isRendered(element) && intersect(box, area);
        if (covered) {
            // Side panels hide much of the board; buttons and the banner are small.
            const kind = element.matches(PANEL_SELECTOR) ? "panel" : "control";
            rects.push({ ...covered, kind });
            if (boardDebug) {
                console.debug(`Board mask (${kind}): ${describeElement(element)} at ${Math.round(covered.x)},` +
                    `${Math.round(covered.y)} ${Math.round(covered.width)}x${Math.round(covered.height)} ` +
                    `(element ${Math.round(box.x)},${Math.round(box.y)} ` +
                    `${Math.round(box.width)}x${Math.round(box.height)})`);
            }
        }
        if (rects.length === MAX_UI_RECTS) {
            break;
        }
    }
    return rects;
}
/** How long a panel waits for the board snapshot before it opens anyway. */
const BOARD_SNAPSHOT_TIMEOUT_MS = 300;
function buildBoardState(video) {
    const picture = getPictureRect(video);
    const rect = clipToViewport(picture);
    const pictureArea = picture.width * picture.height;
    const boardState = {
        sentAt: Date.now(),
        rect,
        visibleFraction: pictureArea > 0 ? (rect.width * rect.height) / pictureArea : 0,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        currentTime: video.currentTime,
        playbackRate: video.playbackRate,
        paused: video.paused || video.ended,
        visibilityState: document.visibilityState,
        uiRects: rect.width > 0 && rect.height > 0 ? extensionUiRects(rect) : [],
    };
    return boardState;
}
function reportBoardState() {
    const video = boardVideo;
    if (!video || pendingSnapshot) {
        return;
    }
    const boardState = buildBoardState(video);
    chrome.runtime.sendMessage({ type: "BOARD_STATE", boardState }, () => {
        // Best effort: the next report follows within seconds.
        void chrome.runtime.lastError;
    });
}
/**
 * Before a panel opens: asks the offscreen document to take the board as it is
 * now, without the panel over it. Resolves when the picture is taken, after
 * BOARD_SNAPSHOT_TIMEOUT_MS at most, or at once when no video is tracked.
 * The caller reports the state once the panel is shown.
 */
function snapshotBeforePanel() {
    const video = boardVideo;
    if (!video) {
        return Promise.resolve();
    }
    pendingSnapshot ?? (pendingSnapshot = requestSnapshot(video));
    return pendingSnapshot;
}
function requestSnapshot(video) {
    const boardState = buildBoardState(video);
    const startedAt = performance.now();
    return new Promise((resolve) => {
        const finish = () => {
            pendingSnapshot = null;
            resolve();
        };
        let timedOut = false;
        const timeoutId = window.setTimeout(() => {
            timedOut = true;
            if (boardDebug) {
                console.debug(`Board snapshot: no reply in ${BOARD_SNAPSHOT_TIMEOUT_MS} ms, panel opens.`);
            }
            finish();
        }, BOARD_SNAPSHOT_TIMEOUT_MS);
        chrome.runtime.sendMessage({ type: "BOARD_SNAPSHOT", boardState }, () => {
            void chrome.runtime.lastError;
            if (timedOut) {
                return;
            }
            window.clearTimeout(timeoutId);
            if (boardDebug) {
                console.debug(`Board snapshot: panel opens after ${Math.round(performance.now() - startedAt)} ms.`);
            }
            finish();
        });
    });
}
/** For scroll and resize: one report once the page settles. */
function reportBoardStateSoon() {
    if (boardSettleTimerId !== null) {
        window.clearTimeout(boardSettleTimerId);
    }
    boardSettleTimerId = window.setTimeout(() => {
        boardSettleTimerId = null;
        reportBoardState();
    }, BOARD_STATE_SETTLE_MS);
}
/** While a panel is dragged: reports at once, then at most every BOARD_STATE_DRAG_MS. */
function reportBoardStateThrottled() {
    if (boardDragTimerId !== null) {
        boardDragMoved = true;
        return;
    }
    boardDragMoved = false;
    reportBoardState();
    boardDragTimerId = window.setTimeout(() => {
        boardDragTimerId = null;
        if (boardDragMoved) {
            reportBoardStateThrottled();
        }
    }, BOARD_STATE_DRAG_MS);
}
/** Stops reporting. */
function stopBoardState() {
    boardListeners?.abort();
    boardListeners = null;
    if (boardTimerId !== null) {
        window.clearInterval(boardTimerId);
        boardTimerId = null;
    }
    if (boardSettleTimerId !== null) {
        window.clearTimeout(boardSettleTimerId);
        boardSettleTimerId = null;
    }
    if (boardDragTimerId !== null) {
        window.clearTimeout(boardDragTimerId);
        boardDragTimerId = null;
    }
    boardVideo = null;
}
/** Reports the recorded video's state: on playback changes, and regularly. */
function trackBoardVideo(video, debug = false) {
    boardDebug = debug;
    if (boardVideo === video) {
        reportBoardState();
        return;
    }
    stopBoardState();
    boardVideo = video;
    boardListeners = new AbortController();
    const { signal } = boardListeners;
    for (const type of ["play", "playing", "pause", "seeked", "ratechange", "ended"]) {
        video.addEventListener(type, reportBoardState, { signal });
    }
    window.addEventListener("resize", reportBoardStateSoon, { signal });
    window.addEventListener("scroll", reportBoardStateSoon, { signal, capture: true, passive: true });
    document.addEventListener("fullscreenchange", reportBoardState, { signal });
    document.addEventListener("visibilitychange", reportBoardState, { signal });
    boardTimerId = window.setInterval(reportBoardState, BOARD_STATE_INTERVAL_MS);
    reportBoardState();
}
window.BoardState = {
    track: trackBoardVideo,
    stop: stopBoardState,
    report: reportBoardState,
    reportThrottled: reportBoardStateThrottled,
    snapshot: snapshotBeforePanel,
};
