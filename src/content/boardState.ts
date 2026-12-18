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

/**
 * The extension's own UI. Where it is drawn over the video, the offscreen
 * document paints the frame black, so it is never sent or compared.
 */
const EXTENSION_UI_SELECTOR =
  "#wrapper-main-button, #secondary-buttons, .la-panel, #lecture-capture-error";

/** Most UI rectangles sent per report; the background's cap (MAX_BOARD_UI_RECTS) matches. */
const MAX_UI_RECTS = 10;

let boardVideo: HTMLVideoElement | null = null;
let boardTimerId: number | null = null;
let boardSettleTimerId: number | null = null;

/** Removes every listener added for the tracked video. */
let boardListeners: AbortController | null = null;

/**
 * The part of the element showing the picture. Videos letterbox by default
 * (object-fit: contain), so black bars are left out.
 */
function getPictureRect(video: HTMLVideoElement): ViewportRect {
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

function clipToViewport(rect: ViewportRect): ViewportRect {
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
function intersect(rect: ViewportRect, area: ViewportRect): ViewportRect | null {
  const left = Math.max(rect.x, area.x);
  const top = Math.max(rect.y, area.y);
  const right = Math.min(rect.x + rect.width, area.x + area.width);
  const bottom = Math.min(rect.y + rect.height, area.y + area.height);

  return right > left && bottom > top
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : null;
}

function isShown(element: HTMLElement): boolean {
  const style = getComputedStyle(element);

  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
}

/**
 * The extension's own UI drawn over the given area, clipped to it. In element
 * fullscreen only the fullscreen element and its contents are rendered, so
 * UI outside it is ignored.
 */
function extensionUiRects(area: ViewportRect): ViewportRect[] {
  const fullscreenElement = document.fullscreenElement;
  const rects: ViewportRect[] = [];

  for (const element of Array.from(document.querySelectorAll<HTMLElement>(EXTENSION_UI_SELECTOR))) {
    if (fullscreenElement && !fullscreenElement.contains(element)) {
      continue;
    }

    const box = element.getBoundingClientRect();
    const covered = box.width > 0 && box.height > 0 && isShown(element) && intersect(box, area);

    if (covered) {
      rects.push(covered);
    }

    if (rects.length === MAX_UI_RECTS) {
      break;
    }
  }

  return rects;
}

function reportBoardState(): void {
  const video = boardVideo;

  if (!video) {
    return;
  }

  const picture = getPictureRect(video);
  const rect = clipToViewport(picture);
  const pictureArea = picture.width * picture.height;

  const boardState: BoardPageState = {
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

  chrome.runtime.sendMessage({ type: "BOARD_STATE", boardState }, () => {
    // Best effort: the next report follows within seconds.
    void chrome.runtime.lastError;
  });
}

/** For scroll and resize: one report once the page settles. */
function reportBoardStateSoon(): void {
  if (boardSettleTimerId !== null) {
    window.clearTimeout(boardSettleTimerId);
  }

  boardSettleTimerId = window.setTimeout(() => {
    boardSettleTimerId = null;
    reportBoardState();
  }, BOARD_STATE_SETTLE_MS);
}

/** Stops reporting. */
function stopBoardState(): void {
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

  boardVideo = null;
}

/** Reports the recorded video's state: on playback changes, and regularly. */
function trackBoardVideo(video: HTMLVideoElement): void {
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
};
