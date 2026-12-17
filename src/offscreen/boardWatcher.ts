// Board capture: watches the tab's video track and decides which frames of
// the recorded video are worth reading. Only the video's rectangle (reported
// by the content script) is ever cropped and sent. All send rules live here.
//
// Every CHECK_INTERVAL_MS a tiny grayscale thumbnail of the video area is
// compared with the previous one. When the picture stays the same for
// STABLE_MS, one full crop is kept as the "pending" frame. It is sent when the
// picture changes completely (slide change, board erased), when enough was
// written since the last send, on pause and before an AI request, within the
// rate limits below.

import { BoardUploader } from "./boardUploader.js";

/** How often the video area is checked. */
const CHECK_INTERVAL_MS = 2500;

/** Page state older than this is not trusted (the page reports every 2.5 s). */
const STATE_MAX_AGE_MS = 6000;

/** Less of the video than this inside the viewport: not checked. */
const MIN_VISIBLE_FRACTION = 0.5;

const THUMB_WIDTH = 64;
const THUMB_HEIGHT = 36;

/**
 * Mean absolute difference (grayscale 0..1, per thumbnail pixel) below which
 * two thumbnails show the same picture. Covers video compression noise, the
 * mouse cursor and small movements; a few new handwritten words exceed it.
 */
const STABLE_DIFF = 0.01;

/** The picture must stay the same this long before a crop of it is kept. */
const STABLE_MS = 4000;

/**
 * A difference this large from the pending frame means the slide changed or
 * the board was erased: text over most of the area is different. On a
 * 64x36 thumbnail, text strokes blur into gray, so a full slide change is
 * roughly 0.05-0.2. Starting value; tune with the debug log.
 */
const BIG_CHANGE_DIFF = 0.08;

/**
 * Enough new writing since the last sent frame to read the board again (about
 * a few lines of handwriting on the thumbnail).
 */
const GRADUAL_CHANGE_DIFF = 0.03;

/** Gradual writing is read again at most this often. */
const GRADUAL_MIN_INTERVAL_MS = 60_000;

/** Minimum time between sends; a big change may send sooner (see below). */
const MIN_SEND_GAP_MS = 20_000;

/** Big-change sends may skip MIN_SEND_GAP_MS, but at most this many per window. */
const MAX_SENDS_PER_WINDOW = 3;
const SEND_WINDOW_MS = 60_000;

/**
 * After this many readings in a row without content (a video without a board),
 * every send waits BACKOFF_SEND_GAP_MS until a reading has content again.
 */
const EMPTY_READINGS_FOR_BACKOFF = 5;
const BACKOFF_SEND_GAP_MS = 3 * 60_000;

/** The sent frame is scaled down to this width (never up), keeping its aspect. */
const MAX_FRAME_WIDTH = 1920;
const FALLBACK_FRAME_WIDTH = 1280;
const JPEG_QUALITY = 0.8;
const FALLBACK_JPEG_QUALITY = 0.6;

/** The server's limit for one decoded image (limits.maxBoardImageBytes). */
const MAX_FRAME_BYTES = 600 * 1024;

/** Width, quality: tried in order until the JPEG fits MAX_FRAME_BYTES. */
const ENCODINGS: ReadonlyArray<[number, number]> = [
  [MAX_FRAME_WIDTH, JPEG_QUALITY],
  [MAX_FRAME_WIDTH, FALLBACK_JPEG_QUALITY],
  [FALLBACK_FRAME_WIDTH, FALLBACK_JPEG_QUALITY],
];

type SendReason = "first" | "big change" | "gradual" | "pause" | "flush";

interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The kept crop of the current stable picture. */
interface PendingFrame {
  image: string;
  thumb: Float32Array;
  videoTime: number;
  sent: boolean;
}

/** Plays the track so its current frame can be drawn. Never shown or attached. */
let videoElement: HTMLVideoElement | null = null;
let timerId: ReturnType<typeof setInterval> | null = null;
let isChecking = false;

let sessionId: string | null = null;
let page: { state: BoardPageState; receivedAt: number } | null = null;

let previousThumb: Float32Array | null = null;

/** When the last tick-to-tick change above STABLE_DIFF was seen. */
let changedAt = 0;

let pending: PendingFrame | null = null;
let lastSent: { thumb: Float32Array; at: number } | null = null;

/** When frames were sent in the last SEND_WINDOW_MS. */
let sendTimes: number[] = [];

function resetFrames(): void {
  previousThumb = null;
  changedAt = 0;
  pending = null;
  lastSent = null;
  sendTimes = [];
}

/** Starts watching the tab's video track. */
function attach(track: MediaStreamTrack): void {
  detach();

  const settings = track.getSettings();
  console.info(
    `Board capture track: ${settings.width}x${settings.height} at ${settings.frameRate} fps`,
  );

  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = new MediaStream([track]);
  video.play().catch((error: unknown) => {
    console.warn("Board capture video did not start:", error);
  });

  videoElement = video;
  timerId = setInterval(() => {
    void check();
  }, CHECK_INTERVAL_MS);
}

/** Stops watching; the track itself is stopped with the audio capture. */
function detach(): void {
  if (timerId !== null) {
    clearInterval(timerId);
    timerId = null;
  }

  if (videoElement) {
    videoElement.srcObject = null;
    videoElement = null;
  }

  page = null;
  resetFrames();
}

/**
 * The tab now plays a different lecture: drop the page state and any frame not
 * yet sent, so no picture of the other video is read.
 */
function hold(): void {
  page = null;
  resetFrames();
}

/** Switches to a lecture session (null: none). Frames of the previous one are dropped. */
function setSession(lectureSessionId: string | null): void {
  if (lectureSessionId !== sessionId) {
    sessionId = lectureSessionId;
    page = null;
    resetFrames();
  }

  BoardUploader.setActiveSession(lectureSessionId);
}

/** The latest page state for this session. A pause sends the pending frame (rule c). */
function setPageState(state: BoardPageState, lectureSessionId: string | undefined): void {
  if (!videoElement || lectureSessionId !== sessionId) {
    return;
  }

  const wasPlaying = page !== null && !page.state.paused;

  page = { state, receivedAt: Date.now() };

  if (state.paused && wasPlaying) {
    trySend("pause", Date.now());
  }
}

/** Sends the pending frame before an AI request (rule c) and waits for its upload. */
async function flush(): Promise<void> {
  if (videoElement) {
    trySend("flush", Date.now());
  }

  await BoardUploader.waitForIdle();
}

function meanAbsoluteDifference(a: Float32Array, b: Float32Array): number {
  let total = 0;

  for (let i = 0; i < a.length; i++) {
    total += Math.abs(a[i] - b[i]);
  }

  return total / a.length;
}

/** Why the video area cannot be checked now, or null if it can. */
function skipReason(now: number, video: HTMLVideoElement): string | null {
  if (!page || now - page.receivedAt > STATE_MAX_AGE_MS) {
    return "no recent page state";
  }

  const { state } = page;

  if (state.paused) {
    return "video paused";
  }

  if (state.visibilityState !== "visible") {
    return "tab hidden";
  }

  if (state.rect.width <= 0 || state.rect.height <= 0) {
    return "video not in view";
  }

  if (state.visibleFraction < MIN_VISIBLE_FRACTION) {
    return "less than half of the video in view";
  }

  if (state.overlayIntersects) {
    return "extension UI over the video";
  }

  if (video.videoWidth === 0 || video.videoHeight === 0) {
    return "no video frame yet";
  }

  return null;
}

/**
 * Maps the video's rectangle (CSS px) to track pixels. The track shows the
 * tab's viewport, so the scale is track size / viewport size.
 */
function toTrackPixels(state: BoardPageState, video: HTMLVideoElement): CropRect | null {
  const scaleX = video.videoWidth / state.innerWidth;
  const scaleY = video.videoHeight / state.innerHeight;
  const x = Math.max(0, Math.round(state.rect.x * scaleX));
  const y = Math.max(0, Math.round(state.rect.y * scaleY));
  const width = Math.min(video.videoWidth - x, Math.round(state.rect.width * scaleX));
  const height = Math.min(video.videoHeight - y, Math.round(state.rect.height * scaleY));

  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function makeThumbnail(video: HTMLVideoElement, crop: CropRect): Float32Array {
  const canvas = new OffscreenCanvas(THUMB_WIDTH, THUMB_HEIGHT);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;

  context.drawImage(
    video,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    THUMB_WIDTH,
    THUMB_HEIGHT,
  );

  const { data } = context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
  const thumb = new Float32Array(THUMB_WIDTH * THUMB_HEIGHT);

  for (let i = 0; i < thumb.length; i++) {
    thumb[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  }

  return thumb;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return btoa(binary);
}

/** The crop as JPEG base64, within MAX_FRAME_BYTES; null if it never fits. */
async function encodeCrop(video: HTMLVideoElement, crop: CropRect): Promise<string | null> {
  for (const [maxWidth, quality] of ENCODINGS) {
    const width = Math.min(crop.width, maxWidth);
    const height = Math.max(1, Math.round((crop.height * width) / crop.width));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d")!;

    context.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);

    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });

    if (blob.size <= MAX_FRAME_BYTES) {
      console.debug(
        `Board frame kept: ${width}x${height}, q${quality}, ${Math.round(blob.size / 1024)} KB`,
      );
      return toBase64(await blob.arrayBuffer());
    }
  }

  console.warn("Board frame dropped: too large even at the smallest setting.");
  return null;
}

/** Video time now, from the last page state and the time since it arrived. */
function currentVideoTime(now: number): number {
  if (!page) {
    return 0;
  }

  const { state, receivedAt } = page;
  const elapsed = state.paused ? 0 : ((now - receivedAt) / 1000) * state.playbackRate;

  return Math.max(0, state.currentTime + elapsed);
}

/** Sends the pending frame if the send rules allow it now. */
function trySend(reason: SendReason, now: number): void {
  if (!pending || pending.sent || sessionId === null) {
    return;
  }

  if (BoardUploader.isBlocked(now)) {
    return;
  }

  if (lastSent && meanAbsoluteDifference(pending.thumb, lastSent.thumb) < STABLE_DIFF) {
    pending.sent = true;
    console.debug(`Board frame not sent (${reason}): same as the last sent frame.`);
    return;
  }

  sendTimes = sendTimes.filter((time) => now - time < SEND_WINDOW_MS);

  const sinceLastSend = lastSent ? now - lastSent.at : Infinity;
  let waitReason: string | null = null;

  if (BoardUploader.emptyReadingsInARow() >= EMPTY_READINGS_FOR_BACKOFF) {
    if (sinceLastSend < BACKOFF_SEND_GAP_MS) {
      waitReason = "back-off after readings without content";
    }
  } else if (reason === "big change") {
    if (sendTimes.length >= MAX_SENDS_PER_WINDOW) {
      waitReason = `${MAX_SENDS_PER_WINDOW} sends in the last minute`;
    }
  } else if (sinceLastSend < MIN_SEND_GAP_MS) {
    waitReason = "too soon after the last send";
  }

  if (waitReason) {
    console.debug(`Board frame waits (${reason}): ${waitReason}.`);
    return;
  }

  pending.sent = true;
  lastSent = { thumb: pending.thumb, at: now };
  sendTimes.push(now);

  console.debug(`Board frame sent (${reason}) at video time ${pending.videoTime.toFixed(1)} s.`);

  BoardUploader.queueFrame({
    image: pending.image,
    videoTime: pending.videoTime,
    lectureSessionId: sessionId,
  });
}

/** One check of the video area (every CHECK_INTERVAL_MS). */
async function check(): Promise<void> {
  const video = videoElement;

  if (!video || isChecking || sessionId === null) {
    return;
  }

  const now = Date.now();
  const skip = skipReason(now, video);

  if (skip) {
    console.debug(`Board check skipped: ${skip}.`);
    return;
  }

  const crop = toTrackPixels(page!.state, video);

  if (!crop) {
    return;
  }

  const thumb = makeThumbnail(video, crop);
  const changeSincePrevious = previousThumb ? meanAbsoluteDifference(thumb, previousThumb) : 1;
  const changeSincePending = pending ? meanAbsoluteDifference(thumb, pending.thumb) : 1;

  previousThumb = thumb;

  if (changeSincePrevious > STABLE_DIFF) {
    changedAt = now;
  }

  console.debug(
    `Board check: change ${changeSincePrevious.toFixed(3)}, ` +
      `vs pending ${pending ? changeSincePending.toFixed(3) : "-"}, ` +
      `stable ${((now - changedAt) / 1000).toFixed(1)} s`,
  );

  // a) The slide changed or the board was erased: send the most complete
  // version of the previous picture.
  if (pending && changeSincePending >= BIG_CHANGE_DIFF) {
    trySend("big change", now);
  }

  // A new stable picture: keep one full crop of it.
  if (now - changedAt >= STABLE_MS && changeSincePending >= STABLE_DIFF) {
    isChecking = true;

    try {
      const checkedSession = sessionId;
      const videoTime = currentVideoTime(now);
      const image = await encodeCrop(video, crop);

      if (image && checkedSession === sessionId && video === videoElement) {
        pending = { image, thumb, videoTime, sent: false };
      }
    } catch (error) {
      console.warn("Could not encode a board frame:", error);
    } finally {
      isChecking = false;
    }
  }

  // b) Gradual writing: enough new since the last send, at most once a
  // minute. The first stable picture of a session is sent at once.
  if (
    pending &&
    !pending.sent &&
    (!lastSent ||
      (now - lastSent.at >= GRADUAL_MIN_INTERVAL_MS &&
        meanAbsoluteDifference(pending.thumb, lastSent.thumb) >= GRADUAL_CHANGE_DIFF))
  ) {
    trySend(lastSent ? "gradual" : "first", Date.now());
  }
}

export const BoardWatcher = {
  attach,
  detach,
  hold,
  setSession,
  setPageState,
  flush,
};
