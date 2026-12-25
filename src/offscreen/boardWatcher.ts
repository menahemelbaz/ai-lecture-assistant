// Board capture: watches the tab's video track and decides which frames of
// the recorded video are worth reading. Only the video's rectangle (reported
// by the content script) is ever cropped and sent, with the extension's own UI
// painted black. All send rules live here.
//
// Every CHECK_INTERVAL_MS a small grayscale thumbnail of the video area is
// compared with the previous one, cell by cell (a GRID_COLUMNS x GRID_ROWS
// grid); the measure is the fraction of cells that changed. When the picture
// stays calm for STABLE_MS, a full crop is kept as the "pending" frame (always
// the latest stable picture). Send rules:
//   1. A big change (new slide, board erased) sends the pending frame: what
//      was there before the change.
//   2. Gradual writing: at most once a minute, when enough changed since the
//      last send.
//   3. No stable picture (a moving lecturer): once a minute, the calmest
//      picture of that minute, if it differs enough from the last sent one.
//   4. On pause, and before an AI request (flush: what is on screen now).
// While one of our panels opens, moves or closes, the page state and the track
// may disagree about where it is, so the regular checks pause (panelsUnsettled).
// At least MIN_SEND_GAP_MS between sends, except big-change and flush sends,
// which are capped at MAX_SENDS_PER_WINDOW per SEND_WINDOW_MS.

import { BoardUploader } from "./boardUploader.js";

/** How often the video area is checked. */
const CHECK_INTERVAL_MS = 2500;

/** Page state older than this is not trusted (the page reports every 2.5 s). */
const STATE_MAX_AGE_MS = 6000;

/**
 * After a panel opened, moved or closed, a track frame may still show it where
 * it was (the track runs at 2 fps at most). For this long the regular checks
 * wait, and the flush masks the previous place too.
 */
const PANEL_SETTLE_MS = 1000;

/**
 * A snapshot request older than this is not drawn: the page stopped waiting
 * (BOARD_SNAPSHOT_TIMEOUT_MS in boardState.ts) and the panel is already open.
 */
const SNAPSHOT_MAX_DELAY_MS = 300;

/** Less of the video than this inside the viewport: not checked. */
const MIN_VISIBLE_FRACTION = 0.5;

/**
 * Our UI masked over more than this share of the video: not checked. The
 * rest would be too little of the picture to compare or read.
 */
const MAX_MASKED_FRACTION = 0.4;

/** The thumbnail compared between checks: 8x8 pixels per grid cell. */
const THUMB_WIDTH = 128;
const THUMB_HEIGHT = 72;
const GRID_COLUMNS = 16;
const GRID_ROWS = 9;
const CELL_WIDTH = THUMB_WIDTH / GRID_COLUMNS;
const CELL_HEIGHT = THUMB_HEIGHT / GRID_ROWS;

/**
 * A cell has changed when the mean absolute difference of its pixels
 * (grayscale 0..1) exceeds this, after the whole picture's brightness shift is
 * removed (camera exposure drift). Compression noise averages out far below
 * it; a handwritten word covering a few percent of a cell (about 120x120
 * video pixels at 1920 wide) at board contrast reaches it; a person passing
 * through a cell exceeds it many times over.
 */
const CELL_DIFF = 0.03;

/**
 * Share of changed cells (0..1) up to which consecutive checks count as calm:
 * up to 11 of 144 cells, i.e. the cursor, fading player controls, a hand
 * writing, or a small webcam inset in a corner. A lecturer walking in front
 * of the board changes far more.
 */
const CALM_FRACTION = 0.08;

/** The picture must stay calm this long before a crop of it is kept. */
const STABLE_MS = 4000;

/**
 * Up to this share of changed cells (4 of 144), two pictures are the same:
 * a frame like that is not sent again, and the pending frame is not replaced
 * by it.
 */
const SAME_FRACTION = 0.03;

/**
 * Enough new since the last send to read the board again (gradual writing,
 * the calmest fallback, the flush): 15 of 144 cells, about two or three lines
 * of handwriting across the board. Above a webcam inset's constant change.
 */
const GRADUAL_FRACTION = 0.1;

/**
 * A change from the pending frame this large means a new slide or an erased
 * board: text over a large part of the picture is different. Slides of one
 * template share their background and title bar, so a slide change is often
 * well under half the cells. A lecturer moving from one side to the other
 * can reach this too; such a send is then only an early read of the board.
 * Also the limit for "the screen still shows that board chunk".
 */
const BIG_CHANGE_FRACTION = 0.25;

/**
 * A pending frame that differs from the picture by less than SAME_FRACTION
 * but not at all is replaced at most this often (a webcam inset would
 * otherwise cause an encode on every check).
 */
const PENDING_REFRESH_MS = 10_000;

/**
 * While the picture is calm and none of our UI is over it, a clean crop is
 * encoded at most this often (when no other encode in that check already gave
 * one), so a clean frame is at hand when the chat panel opens.
 */
const CLEAN_FRAME_INTERVAL_MS = 10_000;

/**
 * A clean frame older than this never stands in for a masked picture: the
 * hidden part of the board may have changed meanwhile without any sign in the
 * visible part.
 */
const CLEAN_FRAME_MAX_AGE_MS = 3 * 60_000;

/**
 * A clean frame stands in for a masked picture when their unmasked cells
 * differ by at most SAME_FRACTION. The strict limit on purpose: anything
 * newly written on the visible part (or a lecturer in front of it) means the
 * clean frame is no longer what the student sees, and the masked frame is
 * sent instead. GRADUAL_FRACTION would let up to two lines of new writing go
 * missing from exactly the frame the question is about.
 */
const CLEAN_MATCH_FRACTION = SAME_FRACTION;

/** Gradual writing and the calmest fallback are read at most this often. */
const SLOW_SEND_INTERVAL_MS = 60_000;

/** Minimum time between sends; big-change and flush sends may come sooner. */
const MIN_SEND_GAP_MS = 20_000;

/** Sends that may skip MIN_SEND_GAP_MS: at most this many per window. */
const MAX_SENDS_PER_WINDOW = 3;
const SEND_WINDOW_MS = 60_000;

/**
 * After this many readings in a row without content (a video without a board),
 * every send waits BACKOFF_SEND_GAP_MS until a reading has content again.
 */
const EMPTY_READINGS_FOR_BACKOFF = 5;
const BACKOFF_SEND_GAP_MS = 3 * 60_000;

/** Before an AI request, the board reading is awaited at most this long. */
const BOARD_FLUSH_WAIT_MS = 10_000;

/**
 * When the flush cannot look at the video (e.g. our panel covers most of it),
 * the last check's thumbnail stands for the screen if it is this recent.
 */
const LAST_LOOK_MAX_AGE_MS = 10_000;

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

/** Size of the dev-only preview of a sent frame in the console. */
const DEBUG_PREVIEW_WIDTH = 320;
const DEBUG_PREVIEW_HEIGHT = 180;

type SendReason =
  | "first"
  | "big change"
  | "gradual"
  | "calmest"
  | "pause"
  | "flush"
  | "flush (before panel)"
  | "flush (masked)";

/** The reason as logged; "(clean frame)" when the last clean frame stood in. */
type SendLabel = SendReason | `${SendReason} (clean frame)`;

/** A rectangle in track pixels. */
interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A rectangle as fractions (0..1) of the cropped video area. */
interface UnitRect {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: BoardUiRect["kind"];
}

/** A grayscale thumbnail and which of its grid cells our UI covered. */
interface Thumb {
  pixels: Float32Array;
  /** 1 for each grid cell that was (partly) masked; such cells are not compared. */
  maskedCells: Uint8Array;
  /** 1 for each grid cell (partly) covered by a panel (a subset of maskedCells). */
  panelCells: Uint8Array;
}

/** One look at the video area. */
interface Look {
  crop: CropRect;
  masks: UnitRect[];
  thumb: Thumb;
}

/** An encoded crop, ready to send. */
interface Frame {
  image: string;
  width: number;
  height: number;
  /**
   * How many panel and control rectangles were painted black. A frame without
   * panel areas counts as clean.
   */
  panelMasks: number;
  controlMasks: number;
  /** When it was encoded (the capture time). */
  encodedAt: number;
  thumb: Thumb;
  videoTime: number;
}

/** The latest stable picture. */
interface PendingFrame extends Frame {
  keptAt: number;
  sent: boolean;
}

/**
 * The calmest picture since the last send, with its calm score: the share of
 * cells changed since the check before or covered by a panel.
 */
interface CalmestFrame extends Frame {
  change: number;
}

/** Plays the track so its current frame can be drawn. Never shown or attached. */
let videoElement: HTMLVideoElement | null = null;
let timerId: ReturnType<typeof setInterval> | null = null;
let isChecking = false;
let debugFrames = false;

let sessionId: string | null = null;
let page: { state: BoardPageState; receivedAt: number } | null = null;

/**
 * A snapshot was requested, so a panel is opening, and the page has not yet
 * reported where it is.
 */
let panelOpening = false;

/** When the reported panel areas last changed. */
let panelsChangedAt = 0;

/** Raised when a panel opens, moves or closes, to drop frames begun before it. */
let panelVersion = 0;

/** Panel areas (CSS px) replaced less than PANEL_SETTLE_MS ago. */
let previousPanels: { rect: BoardUiRect; until: number }[] = [];

/** The crop mapping last logged (logged again when it changes). */
let loggedMapping = "";

let previousThumb: Thumb | null = null;
let lastLook: { thumb: Thumb; at: number } | null = null;

/** When the last check-to-check change above CALM_FRACTION was seen. */
let changedAt = 0;

let pending: PendingFrame | null = null;
let calmest: CalmestFrame | null = null;

/** The most recent encoded crop without any masked area. */
let lastClean: Frame | null = null;

/**
 * The board taken right before one of our panels opened (BOARD_SNAPSHOT),
 * encoded after the reply; the frame is null if encoding failed.
 */
let preOpen: { takenAt: number; frame: Promise<Frame | null> } | null = null;

/** Board chunk video times of sent frames, from their readings. */
let frameReadings = new WeakMap<Frame, number>();
let lastSent: { thumb: Thumb; at: number } | null = null;

/** Start of the current slow-send period: the last send or calmest decision. */
let periodStart = 0;

/** When frames were sent in the last SEND_WINDOW_MS. */
let sendTimes: number[] = [];

/** The last sent frame whose reading has a board chunk, and that chunk's video time. */
let shownBoard: { thumb: Thumb; boardVideoTime: number } | null = null;

function resetFrames(): void {
  previousThumb = null;
  lastLook = null;
  changedAt = 0;
  pending = null;
  calmest = null;
  lastClean = null;
  preOpen = null;
  frameReadings = new WeakMap();
  lastSent = null;
  periodStart = Date.now();
  sendTimes = [];
  shownBoard = null;
  panelOpening = false;
  panelsChangedAt = 0;
  panelVersion += 1;
  previousPanels = [];
}

/** Starts watching the tab's video track. `debug`: log sent frames as images. */
function attach(track: MediaStreamTrack, debug = false): void {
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
  debugFrames = debug;
  loggedMapping = "";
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

function panelRects(state: BoardPageState): BoardUiRect[] {
  return state.uiRects.filter((ui) => ui.kind === "panel");
}

/** Notes a change of the panel areas between two page states. */
function trackPanels(before: BoardPageState | null, after: BoardPageState): void {
  const old = before ? panelRects(before) : [];

  if (JSON.stringify(old) === JSON.stringify(panelRects(after))) {
    return;
  }

  const now = Date.now();

  panelVersion += 1;
  panelsChangedAt = now;
  previousPanels = [
    ...previousPanels.filter(({ until }) => until > now),
    ...old.map((rect) => ({ rect, until: now + PANEL_SETTLE_MS })),
  ];
}

/** Whether a panel may be on the track somewhere else than the page state says. */
function panelsUnsettled(now: number): boolean {
  return panelOpening || now - panelsChangedAt < PANEL_SETTLE_MS;
}

/** The latest page state for this session. A pause sends the pending frame. */
function setPageState(state: BoardPageState, lectureSessionId: string | undefined): void {
  if (!videoElement || lectureSessionId !== sessionId) {
    return;
  }

  // Overtaken by a newer state on the way.
  if (page && state.sentAt < page.state.sentAt) {
    return;
  }

  const wasPlaying = page !== null && !page.state.paused;

  trackPanels(page?.state ?? null, state);
  page = { state, receivedAt: Date.now() };
  panelOpening = false;

  if (state.paused && wasPlaying && pending && !pending.sent) {
    sendPreferClean(pending, "pause", Date.now());
  }
}

/**
 * Share of grid cells (0..1) that differ between two thumbnails. Cells masked
 * in either are left out. The median brightness shift of the cells is
 * removed first, so a camera's exposure drift does not count as change.
 */
function changedFraction(a: Thumb, b: Thumb): number {
  const cells: number[] = [];
  const shifts: number[] = [];
  const cellPixels = CELL_WIDTH * CELL_HEIGHT;

  for (let cell = 0; cell < GRID_COLUMNS * GRID_ROWS; cell++) {
    if (a.maskedCells[cell] || b.maskedCells[cell]) {
      continue;
    }

    const left = (cell % GRID_COLUMNS) * CELL_WIDTH;
    const top = Math.floor(cell / GRID_COLUMNS) * CELL_HEIGHT;
    let shift = 0;

    for (let y = top; y < top + CELL_HEIGHT; y++) {
      for (let x = left; x < left + CELL_WIDTH; x++) {
        shift += a.pixels[y * THUMB_WIDTH + x] - b.pixels[y * THUMB_WIDTH + x];
      }
    }

    cells.push(cell);
    shifts.push(shift / cellPixels);
  }

  if (cells.length === 0) {
    return 0;
  }

  const sorted = [...shifts].sort((x, y) => x - y);
  const offset = sorted[Math.floor(sorted.length / 2)];
  let changed = 0;

  for (const cell of cells) {
    const left = (cell % GRID_COLUMNS) * CELL_WIDTH;
    const top = Math.floor(cell / GRID_COLUMNS) * CELL_HEIGHT;
    let total = 0;

    for (let y = top; y < top + CELL_HEIGHT; y++) {
      for (let x = left; x < left + CELL_WIDTH; x++) {
        total += Math.abs(a.pixels[y * THUMB_WIDTH + x] - b.pixels[y * THUMB_WIDTH + x] - offset);
      }
    }

    if (total / cellPixels > CELL_DIFF) {
      changed += 1;
    }
  }

  return changed / cells.length;
}

/**
 * Share of grid cells (0..1) covered by a panel. Masked controls (buttons,
 * banner) do not count: they are small and may stay over the video, e.g. the
 * main button inside a fullscreen player.
 */
function panelShare(thumb: Thumb): number {
  return thumb.panelCells.reduce((sum, value) => sum + value, 0) / thumb.panelCells.length;
}

/**
 * The last clean frame (no panel over it), if it can stand in for a picture
 * with a panel over it: recent enough, and the same on the cells that are not
 * masked. Null for a picture without panel cells.
 */
function cleanStandIn(thumb: Thumb, now: number): Frame | null {
  if (!lastClean || panelShare(thumb) === 0 || now - lastClean.encodedAt > CLEAN_FRAME_MAX_AGE_MS) {
    return null;
  }

  return changedFraction(thumb, lastClean.thumb) <= CLEAN_MATCH_FRACTION ? lastClean : null;
}

/** Why the video area cannot be checked now, or null if it can. */
function skipReason(now: number, video: HTMLVideoElement, allowPaused: boolean): string | null {
  if (!page || now - page.receivedAt > STATE_MAX_AGE_MS) {
    return "no recent page state";
  }

  const { state } = page;

  if (state.paused && !allowPaused) {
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

  if (video.videoWidth === 0 || video.videoHeight === 0) {
    return "no video frame yet";
  }

  return null;
}

/**
 * Maps the video's rectangle (CSS px) to track pixels. Chrome fits the tab's
 * viewport into the track like "object-fit: contain": one scale for both axes,
 * centered, with black bars on the sides or top and bottom when the aspect
 * ratios differ. Computed on every check, since the track size may change.
 */
function toTrackPixels(state: BoardPageState, video: HTMLVideoElement): CropRect | null {
  const trackWidth = video.videoWidth;
  const trackHeight = video.videoHeight;
  const scale = Math.min(trackWidth / state.innerWidth, trackHeight / state.innerHeight);
  const offsetX = (trackWidth - state.innerWidth * scale) / 2;
  const offsetY = (trackHeight - state.innerHeight * scale) / 2;

  const left = Math.max(0, Math.round(offsetX + state.rect.x * scale));
  const top = Math.max(0, Math.round(offsetY + state.rect.y * scale));
  const right = Math.min(
    trackWidth,
    Math.round(offsetX + (state.rect.x + state.rect.width) * scale),
  );
  const bottom = Math.min(
    trackHeight,
    Math.round(offsetY + (state.rect.y + state.rect.height) * scale),
  );
  const crop = { x: left, y: top, width: right - left, height: bottom - top };

  const mapping =
    `track ${trackWidth}x${trackHeight}, viewport ${state.innerWidth}x${state.innerHeight} ` +
    `at devicePixelRatio ${state.devicePixelRatio}, scale ${scale.toFixed(3)}, ` +
    `offset ${offsetX.toFixed(1)},${offsetY.toFixed(1)}, ` +
    `crop ${crop.x},${crop.y} ${crop.width}x${crop.height}`;

  if (mapping !== loggedMapping) {
    loggedMapping = mapping;
    console.info(`Board crop mapping: ${mapping}`);
  }

  return crop.width > 0 && crop.height > 0 ? crop : null;
}

/**
 * Our UI rectangles as fractions of the video rectangle, with the places panels
 * left a moment ago (they may still be on the track).
 */
function toUnitRects(state: BoardPageState, now: number): UnitRect[] {
  const { rect } = state;
  const recent = previousPanels.filter(({ until }) => until > now).map((panel) => panel.rect);

  return [...state.uiRects, ...recent].map((ui) => ({
    x: (ui.x - rect.x) / rect.width,
    y: (ui.y - rect.y) / rect.height,
    width: ui.width / rect.width,
    height: ui.height / rect.height,
    kind: ui.kind,
  }));
}

/** Paints the masks black on a canvas showing the crop, rounded outwards. */
function paintMasks(
  context: OffscreenCanvasRenderingContext2D,
  masks: UnitRect[],
  width: number,
  height: number,
): void {
  context.fillStyle = "#000";

  for (const mask of masks) {
    const left = Math.max(0, Math.floor(mask.x * width));
    const top = Math.max(0, Math.floor(mask.y * height));
    const right = Math.min(width, Math.ceil((mask.x + mask.width) * width));
    const bottom = Math.min(height, Math.ceil((mask.y + mask.height) * height));

    if (right > left && bottom > top) {
      context.fillRect(left, top, right - left, bottom - top);
    }
  }
}

/** Which thumbnail pixels the masks cover (1 = covered). Pass panel masks only for panel pixels. */
function maskPixels(masks: UnitRect[]): Uint8Array {
  const covered = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT);

  for (const mask of masks) {
    const left = Math.max(0, Math.floor(mask.x * THUMB_WIDTH));
    const top = Math.max(0, Math.floor(mask.y * THUMB_HEIGHT));
    const right = Math.min(THUMB_WIDTH, Math.ceil((mask.x + mask.width) * THUMB_WIDTH));
    const bottom = Math.min(THUMB_HEIGHT, Math.ceil((mask.y + mask.height) * THUMB_HEIGHT));

    for (let y = top; y < bottom; y++) {
      covered.fill(1, y * THUMB_WIDTH + left, y * THUMB_WIDTH + Math.max(left, right));
    }
  }

  return covered;
}

function makeThumbnail(
  video: HTMLVideoElement,
  crop: CropRect,
  masks: UnitRect[],
  covered: Uint8Array,
  panelCovered: Uint8Array,
): Thumb {
  const canvas = new OffscreenCanvas(THUMB_WIDTH, THUMB_HEIGHT);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;

  // Averages the source pixels instead of sampling a few, so a frame shifted
  // by a pixel or recompressed gives the same thumbnail.
  context.imageSmoothingQuality = "high";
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
  paintMasks(context, masks, THUMB_WIDTH, THUMB_HEIGHT);

  const { data } = context.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
  const pixels = new Float32Array(THUMB_WIDTH * THUMB_HEIGHT);
  const maskedCells = new Uint8Array(GRID_COLUMNS * GRID_ROWS);
  const panelCells = new Uint8Array(GRID_COLUMNS * GRID_ROWS);

  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;

    if (covered[i]) {
      const x = i % THUMB_WIDTH;
      const y = Math.floor(i / THUMB_WIDTH);

      const cell = Math.floor(y / CELL_HEIGHT) * GRID_COLUMNS + Math.floor(x / CELL_WIDTH);

      maskedCells[cell] = 1;

      if (panelCovered[i]) {
        panelCells[cell] = 1;
      }
    }
  }

  return { pixels, maskedCells, panelCells };
}

/**
 * Crops the video area, masks our UI and makes its thumbnail. Null (with the
 * reason logged) when it cannot be checked now.
 */
function look(now: number, video: HTMLVideoElement, allowPaused: boolean): Look | null {
  const skip = skipReason(now, video, allowPaused);

  if (skip) {
    console.debug(`Board check skipped: ${skip}.`);
    return null;
  }

  const { state } = page!;
  const crop = toTrackPixels(state, video);

  if (!crop) {
    return null;
  }

  const masks = toUnitRects(state, now);
  const covered = maskPixels(masks);
  const maskedFraction = covered.reduce((sum, value) => sum + value, 0) / covered.length;

  if (maskedFraction > MAX_MASKED_FRACTION) {
    console.debug(
      `Board check skipped: extension UI covers ${Math.round(maskedFraction * 100)}% of the video.`,
    );
    return null;
  }

  const panelCovered = maskPixels(masks.filter((mask) => mask.kind === "panel"));

  return { crop, masks, thumb: makeThumbnail(video, crop, masks, covered, panelCovered) };
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return btoa(binary);
}

/** The masked crop as JPEG base64, within MAX_FRAME_BYTES; null if it never fits. */
async function encodeLook(
  video: HTMLVideoElement,
  seen: Look,
  videoTime: number,
): Promise<Frame | null> {
  return await encodeSource(video, seen.crop, seen.masks, seen.thumb, videoTime);
}

/**
 * Encodes `crop` of a source (the live video, or a canvas drawn from it
 * earlier) with the masks painted black.
 */
async function encodeSource(
  source: CanvasImageSource,
  crop: CropRect,
  masks: UnitRect[],
  thumb: Thumb,
  videoTime: number,
): Promise<Frame | null> {
  for (const [maxWidth, quality] of ENCODINGS) {
    const width = Math.min(crop.width, maxWidth);
    const height = Math.max(1, Math.round((crop.height * width) / crop.width));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d")!;

    context.imageSmoothingQuality = "high";
    context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    paintMasks(context, masks, width, height);

    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });

    if (blob.size <= MAX_FRAME_BYTES) {
      console.debug(
        `Board frame kept: ${width}x${height}, q${quality}, ${Math.round(blob.size / 1024)} KB`,
      );
      return {
        image: toBase64(await blob.arrayBuffer()),
        width,
        height,
        thumb,
        videoTime,
        panelMasks: masks.filter((mask) => mask.kind === "panel").length,
        controlMasks: masks.filter((mask) => mask.kind === "control").length,
        encodedAt: Date.now(),
      };
    }
  }

  console.warn("Board frame dropped: too large even at the smallest setting.");
  return null;
}

/**
 * Encodes a look, or null if it fails or the session or capture changed
 * meanwhile (the frame would belong to another lecture). With `lookVersion`
 * (panelVersion at the look), also null if a panel opened, moved or closed
 * meanwhile: the frame may show it unmasked.
 */
async function encodeForSession(
  video: HTMLVideoElement,
  seen: Look,
  now: number,
  lookVersion?: number,
): Promise<Frame | null> {
  const checkedSession = sessionId;

  try {
    const frame = await encodeLook(video, seen, currentVideoTime(now));

    if (!frame || checkedSession !== sessionId || video !== videoElement) {
      return null;
    }

    if (lookVersion !== undefined && lookVersion !== panelVersion) {
      console.debug("Board frame dropped: a panel opened, moved or closed meanwhile.");
      return null;
    }

    if (frame.panelMasks === 0) {
      lastClean = frame;
    }

    return frame;
  } catch (error) {
    console.warn("Could not encode a board frame:", error);
    return null;
  }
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

/** Dev only: the sent frame as an image in the console, with its size and reason. */
function logDebugFrame(frame: Frame, reason: SendLabel, now: number): void {
  console.debug(
    `%c `,
    `font-size: 1px; padding: ${DEBUG_PREVIEW_HEIGHT / 2}px ${DEBUG_PREVIEW_WIDTH / 2}px; ` +
      `background: #222 url("data:image/jpeg;base64,${frame.image}") center / contain no-repeat;`,
  );
  console.debug(
    `Board frame preview above: ${frame.width}x${frame.height}, ${reason}, ` +
      `video time ${frame.videoTime.toFixed(1)} s, ` +
      (frame.panelMasks === 0
        ? `clean (${frame.controlMasks} control area(s) masked), `
        : `${frame.panelMasks} panel area(s) masked, `) +
      `encoded ${((now - frame.encodedAt) / 1000).toFixed(1)} s before sending`,
  );
}

/**
 * Sends a frame if the send rules allow it now. `skipGap`: big-change and
 * flush sends may come sooner than MIN_SEND_GAP_MS, within the per-window cap.
 * `keepWaiting`: queue behind a frame already waiting instead of replacing it.
 * Returns true if the frame was sent or is the same as the last sent one.
 */
function trySend(
  frame: Frame,
  reason: SendLabel,
  now: number,
  skipGap = false,
  keepWaiting = false,
): boolean {
  // Detached meanwhile (board capture turned off, or capture stopped).
  if (!videoElement || sessionId === null || BoardUploader.isBlocked(now)) {
    return false;
  }

  if (lastSent && changedFraction(frame.thumb, lastSent.thumb) <= SAME_FRACTION) {
    console.debug(`Board frame not sent (${reason}): same as the last sent frame.`);
    markPendingSent(frame);
    return true;
  }

  sendTimes = sendTimes.filter((time) => now - time < SEND_WINDOW_MS);

  const sinceLastSend = lastSent ? now - lastSent.at : Infinity;
  let waitReason: string | null = null;

  if (BoardUploader.emptyReadingsInARow() >= EMPTY_READINGS_FOR_BACKOFF) {
    if (sinceLastSend < BACKOFF_SEND_GAP_MS) {
      waitReason = "back-off after readings without content";
    }
  } else if (skipGap) {
    if (sendTimes.length >= MAX_SENDS_PER_WINDOW) {
      waitReason = `${MAX_SENDS_PER_WINDOW} sends in the last minute`;
    }
  } else if (sinceLastSend < MIN_SEND_GAP_MS) {
    waitReason = "too soon after the last send";
  }

  if (waitReason) {
    console.debug(`Board frame waits (${reason}): ${waitReason}.`);
    return false;
  }

  lastSent = { thumb: frame.thumb, at: now };
  sendTimes.push(now);
  calmest = null;
  periodStart = now;
  markPendingSent(frame);

  console.debug(`Board frame sent (${reason}) at video time ${frame.videoTime.toFixed(1)} s.`);

  if (debugFrames) {
    logDebugFrame(frame, reason, now);
  }

  const sentSession = sessionId;

  BoardUploader.queueFrame(
    {
      image: frame.image,
      videoTime: frame.videoTime,
      lectureSessionId: sentSession,
      // A reading without text keeps the previous chunk: the thumbnail check in
      // flush decides whether that chunk is still on screen.
      onReading: (boardVideoTime) => {
        if (sessionId === sentSession && boardVideoTime !== null) {
          shownBoard = { thumb: frame.thumb, boardVideoTime };
          frameReadings.set(frame, boardVideoTime);
        }
      },
    },
    keepWaiting,
  );

  return true;
}

/** Sends a frame, or the last clean frame in its place when that can stand in. */
function sendPreferClean(frame: Frame, reason: SendReason, now: number, skipGap = false): boolean {
  const standIn = frame.panelMasks > 0 ? cleanStandIn(frame.thumb, now) : null;

  return standIn
    ? trySend(standIn, `${reason} (clean frame)`, now, skipGap)
    : trySend(frame, reason, now, skipGap);
}

/** The pending frame needs no send of its own once a frame like it went out. */
function markPendingSent(sentFrame: Frame): void {
  if (
    pending &&
    !pending.sent &&
    (pending === sentFrame || changedFraction(pending.thumb, sentFrame.thumb) <= SAME_FRACTION)
  ) {
    pending.sent = true;
  }
}

/** One check of the video area (every CHECK_INTERVAL_MS). */
async function check(): Promise<void> {
  const video = videoElement;

  if (!video || isChecking || sessionId === null) {
    return;
  }

  const now = Date.now();

  if (panelsUnsettled(now)) {
    console.debug("Board check skipped: a panel is opening, moving or closing.");
    return;
  }

  const lookVersion = panelVersion;
  const seen = look(now, video, false);

  if (!seen) {
    return;
  }

  const { thumb } = seen;
  const change = previousThumb ? changedFraction(thumb, previousThumb) : 1;
  const changeSincePending = pending ? changedFraction(thumb, pending.thumb) : 1;

  previousThumb = thumb;
  lastLook = { thumb, at: now };

  if (change > CALM_FRACTION) {
    changedAt = now;
  }

  const stable = now - changedAt >= STABLE_MS;

  // For choosing the calmest picture, panel cells count as changed, so a
  // picture with a panel open loses to a clean one. Masked controls are only
  // left out of the comparison.
  const masked = panelShare(thumb);
  const calmScore = Math.min(1, change * (1 - masked) + masked);

  console.debug(
    `Board check: changed cells ${change.toFixed(3)}, panel-masked ${masked.toFixed(3)}, ` +
      `vs pending ${pending ? changeSincePending.toFixed(3) : "-"}, ` +
      `vs sent ${lastSent ? changedFraction(thumb, lastSent.thumb).toFixed(3) : "-"}, ` +
      `calmest ${calmest ? calmest.change.toFixed(3) : "-"}, ` +
      `clean frame ${lastClean ? `${((now - lastClean.encodedAt) / 1000).toFixed(0)} s old` : "-"}, ` +
      `stable ${((now - changedAt) / 1000).toFixed(1)} s`,
  );

  // 1. A new slide or an erased board: send what was there before.
  if (pending && !pending.sent && changeSincePending >= BIG_CHANGE_FRACTION) {
    trySend(pending, "big change", now, true);
  }

  isChecking = true;

  try {
    // At most one encode per check: the new stable picture, else a new
    // calmest candidate, else a clean frame. With our UI over the picture,
    // the last clean frame is used instead when it can stand in.
    let encoded: Frame | null = null;
    let encodes = 0;

    const frameForLook = async (): Promise<Frame | null> => {
      const standIn = cleanStandIn(thumb, now);

      if (standIn) {
        return standIn;
      }

      encodes += 1;
      return await encodeForSession(video, seen, now, lookVersion);
    };

    const refreshPending =
      stable &&
      (!pending ||
        changeSincePending > SAME_FRACTION ||
        (changeSincePending > 0 && now - pending.keptAt >= PENDING_REFRESH_MS));

    if (refreshPending) {
      encoded = await frameForLook();

      if (encoded) {
        pending = { ...encoded, keptAt: now, sent: false };

        if (lastSent && changedFraction(encoded.thumb, lastSent.thumb) <= SAME_FRACTION) {
          pending.sent = true;
        }
      }
    }

    if (!calmest || calmScore < calmest.change) {
      encoded ??= refreshPending ? null : await frameForLook();

      if (encoded) {
        calmest = { ...encoded, change: calmScore };
      }
    }

    if (
      encodes === 0 &&
      masked === 0 &&
      change <= CALM_FRACTION &&
      (!lastClean || now - lastClean.encodedAt >= CLEAN_FRAME_INTERVAL_MS)
    ) {
      await encodeForSession(video, seen, now, lookVersion);
    }
  } finally {
    isChecking = false;
  }

  if (video !== videoElement) {
    return;
  }

  const sendNow = Date.now();

  // 2. Gradual writing, at most once a minute. The first stable picture of a
  // session is sent at once.
  if (
    pending &&
    !pending.sent &&
    (!lastSent ||
      (sendNow - lastSent.at >= SLOW_SEND_INTERVAL_MS &&
        changedFraction(pending.thumb, lastSent.thumb) >= GRADUAL_FRACTION))
  ) {
    trySend(pending, lastSent ? "gradual" : "first", sendNow);
  }

  // 3. No stable picture this minute (a moving lecturer): the calmest one.
  const stableUnsent = pending && !pending.sent && pending.keptAt >= periodStart;

  if (calmest && !stableUnsent && sendNow - periodStart >= SLOW_SEND_INTERVAL_MS) {
    const calmestChange = lastSent ? changedFraction(calmest.thumb, lastSent.thumb) : 1;

    if (calmestChange >= GRADUAL_FRACTION) {
      trySend(calmest, "calmest", sendNow);
    } else {
      console.debug(
        `Board calmest picture not sent: changed cells vs sent ${calmestChange.toFixed(3)}.`,
      );
      calmest = null;
      periodStart = sendNow;
    }
  }
}

/**
 * Right before one of our panels opens: draws the board now, without the
 * panel over it, and returns at once so the panel opens quickly. The JPEG is
 * encoded afterwards. Not kept if our UI is already over the video.
 */
function takeSnapshot(state: BoardPageState, lectureSessionId: string | undefined): void {
  setPageState(state, lectureSessionId);

  const video = videoElement;

  if (
    !video ||
    sessionId === null ||
    lectureSessionId !== sessionId ||
    page?.state !== state // Ignored: a newer state came first.
  ) {
    return;
  }

  // No regular check until the page reports the panel, and none begun before
  // may keep its frame.
  panelOpening = true;
  panelVersion += 1;

  const startedAt = performance.now();
  const now = Date.now();

  if (now - state.sentAt > SNAPSHOT_MAX_DELAY_MS) {
    // An earlier snapshot is not this panel's either: the flush uses the last
    // clean frame or the masked screen.
    preOpen = null;
    console.debug("Board snapshot before panel: not taken, the request came too late.");
    return;
  }

  const seen = look(now, video, true);

  if (!seen) {
    return;
  }

  // Controls (e.g. the main button inside a fullscreen player) are masked in
  // the snapshot; only a panel already open makes it useless.
  if (seen.masks.some((mask) => mask.kind === "panel")) {
    console.debug("Board snapshot before panel: not taken, a panel is already over the video.");
    return;
  }

  const { crop, masks, thumb } = seen;
  const width = Math.min(crop.width, MAX_FRAME_WIDTH);
  const height = Math.max(1, Math.round((crop.height * width) / crop.width));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;

  context.imageSmoothingQuality = "high";
  context.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);

  const videoTime = currentVideoTime(now);
  const snapshotSession = sessionId;
  const whole = { x: 0, y: 0, width, height };

  // Encoded after the reply (the next task), so the panel is not held up.
  const frame = new Promise<void>((resolve) => setTimeout(resolve, 0))
    .then(() => encodeSource(canvas, whole, masks, thumb, videoTime))
    .then((encoded) => {
      if (!encoded || sessionId !== snapshotSession) {
        return null;
      }

      if (!lastClean || lastClean.encodedAt < encoded.encodedAt) {
        lastClean = encoded;
      }

      return encoded;
    })
    .catch((error: unknown) => {
      console.warn("Could not encode the board snapshot:", error);
      return null;
    });

  preOpen = { takenAt: now, frame };

  console.debug(
    `Board snapshot before panel: took ${(performance.now() - startedAt).toFixed(1)} ms ` +
      `at video time ${videoTime.toFixed(1)} s.`,
  );
}

/**
 * Before an AI request: sends what is on screen if it is not in the
 * transcript yet (no MIN_SEND_GAP_MS, within the per-window cap), waits up to
 * BOARD_FLUSH_WAIT_MS for the reading, and returns what is on screen now.
 * Null while board capture is not active.
 */
async function flush(): Promise<BoardOnScreen | null> {
  const video = videoElement;

  if (!video || sessionId === null) {
    return null;
  }

  const now = Date.now();

  // Our panel is over the video (the user asks from the chat): the board as
  // it was right before the panel opened is what the question is about.
  const uiOver = !!page && page.state.uiRects.some((ui) => ui.kind === "panel");
  const before =
    uiOver && preOpen && now - preOpen.takenAt <= CLEAN_FRAME_MAX_AGE_MS
      ? await preOpen.frame
      : null;

  if (video !== videoElement) {
    return null;
  }

  const seen = look(Date.now(), video, true);

  /** The frame whose board chunk the "on screen now" line names, if known. */
  let shown: Frame | null = null;
  let screenThumb: Thumb | null = seen ? seen.thumb : null;

  if (before) {
    trySend(before, "flush (before panel)", Date.now(), true);

    const visibleChange = seen ? changedFraction(seen.thumb, before.thumb) : 0;

    // The visible part changed since the panel opened: read it too, after.
    if (seen && visibleChange >= GRADUAL_FRACTION) {
      const masked = await encodeForSession(video, seen, Date.now());

      if (masked) {
        trySend(masked, "flush (masked)", Date.now(), true, true);
      }
    }

    // Unless the board changed completely meanwhile, the line names the
    // board from before the panel opened.
    if (visibleChange < BIG_CHANGE_FRACTION) {
      shown = before;
      screenThumb = before.thumb;
    }
  } else if (seen) {
    // No snapshot (e.g. the panel was open before capture started): the last
    // clean frame, if it still shows the same picture, replaces the masked one.
    const standIn = cleanStandIn(seen.thumb, now);
    const thumb = standIn ? standIn.thumb : seen.thumb;
    const isNew = !lastSent || changedFraction(thumb, lastSent.thumb) >= GRADUAL_FRACTION;
    const pendingUnsent = pending && !pending.sent ? pending : null;

    if (isNew && pendingUnsent && changedFraction(thumb, pendingUnsent.thumb) < GRADUAL_FRACTION) {
      sendPreferClean(pendingUnsent, "flush", now, true);
    } else if (isNew && standIn) {
      trySend(standIn, "flush (clean frame)", now, true);
    } else if (isNew) {
      const frame = await encodeForSession(video, seen, now);

      if (frame) {
        trySend(frame, "flush", Date.now(), true);
      }
    } else if (pendingUnsent) {
      sendPreferClean(pendingUnsent, "flush", now, true);
    }

    screenThumb = thumb;
  } else if (pending && !pending.sent) {
    sendPreferClean(pending, "flush", now, true);
  }

  if (screenThumb) {
    lastLook = { thumb: screenThumb, at: now };
  }

  await BoardUploader.waitForIdle(BOARD_FLUSH_WAIT_MS);

  if (video !== videoElement || !page) {
    return null;
  }

  // The chunk read from that frame; else the last chunk whose frame still
  // matches the screen (a masked screen through the last clean frame).
  const direct = shown ? frameReadings.get(shown) : undefined;
  const screen = lastLook && Date.now() - lastLook.at <= LAST_LOOK_MAX_AGE_MS ? lastLook : null;
  const compared = screen ? (cleanStandIn(screen.thumb, Date.now())?.thumb ?? screen.thumb) : null;
  const matches =
    compared && shownBoard && changedFraction(compared, shownBoard.thumb) < BIG_CHANGE_FRACTION;

  return {
    videoTime: currentVideoTime(Date.now()),
    boardVideoTime: direct ?? (matches ? shownBoard!.boardVideoTime : null),
  };
}

export const BoardWatcher = {
  attach,
  detach,
  hold,
  setSession,
  setPageState,
  takeSnapshot,
  flush,
};
