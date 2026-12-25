// Shared type definitions used throughout the Audio Script extension.

type ExtensionMessageType =
  | "CAPTURE_ARMED"
  | "CAPTURE_DISARMED"
  | "CAPTURE_ERROR"
  | "OPEN_OPTIONS"
  | "IS_TAB_ACTIVE"
  | "START_RECORDING"
  | "STOP_RECORDING"
  | "ASK_LECTURE"
  | "SAVE_CHAT_MESSAGE"
  | "GET_CHAT_HISTORY"
  | "GENERATE_SUMMARY"
  | "QUIZ_TOPICS"
  | "QUIZ_QUESTION"
  | "TRANSCRIPT_CHUNK"
  | "TRANSCRIPTION_ERROR"
  | "AUDIO_SILENCE"
  | "BOARD_STATE"
  | "BOARD_SNAPSHOT"
  | "BOARD_TEXT"
  | "GET_SESSION_TOKEN"
  | "SESSION_REJECTED"
  | "AUTH_SIGN_IN"
  | "AUTH_SIGN_OUT"
  | "AUTH_STATUS"
  | "AUTH_DELETE_ACCOUNT"
  | "START_TAB_CAPTURE_INTERNAL"
  | "PAUSE_TAB_CAPTURE_INTERNAL"
  | "RESUME_TAB_CAPTURE_INTERNAL"
  | "STOP_TAB_CAPTURE_INTERNAL"
  | "FLUSH_AUDIO_INTERNAL"
  | "BOARD_STATE_INTERNAL"
  | "BOARD_SNAPSHOT_INTERNAL"
  | "STOP_BOARD_CAPTURE_INTERNAL"
  | "GENERATE_SUMMARY_INTERNAL"
  | "ACCOUNT_CHANGED_INTERNAL";

/**
 * Why a request to the server failed. Most kinds are the server's own
 * (server/src/errors.ts). Local kinds: not_signed_in (no session, or HTTP
 * 401), network (unreachable, or no answer in time) and request_failed (any
 * response the extension does not recognize).
 */
type ServerErrorKind =
  | "invalid_request"
  | "too_large"
  | "unsupported_audio"
  | "service_busy"
  | "timeout"
  | "upstream_failed"
  | "not_found"
  | "internal"
  | "quota_exceeded"
  | "free_tier_paused"
  | "quiz_set_invalid"
  | "rate_limited"
  | "not_signed_in"
  | "network"
  | "request_failed";

type QuotaKind = "audio" | "ai_actions" | "board_frames";

interface ServerFailure {
  ok: false;
  errorKind: ServerErrorKind;
  error: string;
  /** quota_exceeded and free_tier_paused: when it ends (ISO date). */
  resetsAt?: string;
  quota?: QuotaKind;
  /** quiz_set_invalid: not_found, expired or exhausted. */
  reason?: string;
  /** rate_limited: how long to wait before the next request, if the server said. */
  retryAfterSeconds?: number;
}

type ServerResult<T> = { ok: true; data: T } | ServerFailure;

/** Capture state is persisted to survive service worker restarts. */
type CaptureMode = "tab";
type CaptureStatus = "armed" | "recording" | "paused";

/** A rectangle in CSS pixels, relative to the viewport. */
interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Board capture: where the recorded video is on the page and how it plays.
 * Sent by the content script; the offscreen document crops tab frames with it.
 */
interface BoardPageState {
  /** When the page built this state (Date.now()). */
  sentAt: number;
  /** The part of the video inside the viewport (CSS px). */
  rect: ViewportRect;
  /** Share of the video's area inside the viewport, 0..1. */
  visibleFraction: number;
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  /** Video time in seconds. */
  currentTime: number;
  playbackRate: number;
  paused: boolean;
  visibilityState: DocumentVisibilityState;
  /**
   * The extension's own rendered UI over the video (CSS px, clipped to `rect`,
   * at most MAX_BOARD_UI_RECTS). These areas are painted black before a frame
   * is compared or sent.
   */
  uiRects: BoardUiRect[];
}

/**
 * One area of the extension's UI over the video. "panel": a side panel (chat,
 * summary, quiz), which hides a large part of the board. "control": the main
 * button, the action buttons or the error banner: small, masked but never
 * treated as "our UI is over the video".
 */
interface BoardUiRect extends ViewportRect {
  kind: "panel" | "control";
}

/**
 * Board capture: what is on screen when an AI request is made. Returned by the
 * offscreen document's flush (FLUSH_AUDIO_INTERNAL).
 */
interface BoardOnScreen {
  /** Video time (s) now. */
  videoTime: number;
  /**
   * Video time (s) of the board chunk ("[Board m:ss]") that matches the
   * screen, or null when none does.
   */
  boardVideoTime: number | null;
}

/** The server's reading of one board frame (POST /v1/board). */
interface BoardReading {
  hasContent: boolean;
  kind: "slide" | "whiteboard" | "tablet" | "other";
  text: string;
}

/** Metadata identifying the lecture and its video source. */
interface LectureContext {
  pageUrl: string;
  pageTitle: string;
  videoSrc: string | null;
  videoDuration: number | null;
}

/** Represents an active lecture recording session. */
interface LectureSession {
  id: string;
  tabId: number;
  context: LectureContext;
  startedAt: number;
}

/** Represents a completed question-and-answer exchange in the lecture chat. */
interface ChatExchange {
  question: string;
  answer: string;
}

/** Represents one possible answer in a quiz question. */
interface QuizOption {
  text: string;
  isCorrect: boolean;
  explanation: string;
}

/** Message payload shared between extension contexts. */
interface ExtensionMessage {
  type: ExtensionMessageType;
  target?: "offscreen";
  streamId?: string;
  question?: string;
  answer?: string;
  topic?: string;
  /** Questions already shown in the current practice set, to avoid repeats. */
  previousQuestions?: string[];
  /** The server's id for a practice set; sent with every question request. */
  quizSetId?: string;
  text?: string;
  /** The lecture session an audio chunk or its transcript belongs to. */
  lectureSessionId?: string;
  errorKind?: ServerErrorKind;
  resetsAt?: string;
  quota?: QuotaKind;
  /**
   * AUDIO_SILENCE: true when about a minute of captured audio was silent, false
   * when sound arrives again after that.
   */
  silent?: boolean;
  /**
   * BOARD_STATE / BOARD_SNAPSHOT (content -> background) and
   * BOARD_STATE_INTERNAL / BOARD_SNAPSHOT_INTERNAL (background -> offscreen,
   * with lectureSessionId). A snapshot is taken before a panel opens.
   */
  boardState?: BoardPageState;
  /**
   * START_TAB_CAPTURE_INTERNAL: also capture the tab's video for board
   * capture.
   */
  boardCapture?: boolean;
  /**
   * START_TAB_CAPTURE_INTERNAL: dev only, log every sent board frame as an
   * image in the offscreen console.
   */
  boardDebugFrames?: boolean;
  /** BOARD_TEXT: video time (s) of the frame the text was read from. */
  videoTime?: number;
  /** GENERATE_SUMMARY_INTERNAL only. */
  transcript?: string;
  /** SESSION_REJECTED: SHA-256 of the rejected token, never the token itself. */
  tokenFingerprint?: string;
  lectureContext?: LectureContext;
  confirmNewSession?: boolean;
  /**
   * START_RECORDING: continue only if this is the recorded lecture, never
   * start a new session (sent for playback the user did not start).
   */
  resumeOnly?: boolean;
  /** START_RECORDING: when this video started playing (ms since the epoch). */
  videoStartedAt?: number;
  /**
   * PAUSE_TAB_CAPTURE_INTERNAL: drop buffered audio from this time on and keep
   * the rest for when the same lecture continues.
   */
  discardAudioSince?: number;
}

/** Response returned by recording lifecycle operations. */
interface RecordingResponse {
  ok: boolean;
  info?: string;
  error?: string;
  requiresSessionConfirmation?: boolean;
  active?: boolean;
  /** START_RECORDING: board capture is on, so the page should report BOARD_STATE. */
  boardCapture?: boolean;
  /** START_RECORDING: dev only, log the masked extension UI in the page console. */
  boardDebugFrames?: boolean;
}

/** Response returned after requesting a lecture summary. */
interface SummaryResponse {
  ok: boolean;
  info?: string;
  error?: string;
  errorKind?: ServerErrorKind;
  html?: string;
}

/** Response returned by internal offscreen capture operations. */
interface InternalCaptureResponse {
  ok: boolean;
  error?: string;
  /** FLUSH_AUDIO_INTERNAL: what is on screen now, while board capture is active. */
  onScreen?: BoardOnScreen | null;
}

/**
 * Response carrying the server session token to the offscreen document, which
 * has no storage access. Never sent to any other context.
 */
interface SessionTokenResponse {
  ok: boolean;
  sessionToken?: string | null;
  error?: string;
}

/**
 * Why a sign-in or account request to the server failed.
 * cancelled: the user closed the Google window; network: no answer from Google
 * or the server; google_error: Google returned an error instead of a token;
 * invalid_google_token: the server rejected the Google token; server_busy:
 * the server is temporarily unavailable; server_error: any other server
 * failure; not_allowed: the message did not come from the options page.
 */
type AuthErrorKind =
  | "cancelled"
  | "network"
  | "google_error"
  | "invalid_google_token"
  | "server_busy"
  | "server_error"
  | "not_allowed";

/** Today's usage and limits as returned by the server's GET /v1/usage. */
interface ServerUsage {
  plan: string;
  day: string;
  resetsAt: string;
  audio: { usedSeconds: number; limitSeconds: number };
  aiActions: { used: number; limit: number };
  freeTierPaused: boolean;
  freeTierResetsAt?: string;
}

/**
 * Response to AUTH_SIGN_IN, AUTH_SIGN_OUT, AUTH_STATUS and AUTH_DELETE_ACCOUNT
 * (options page only).
 * The session token itself never leaves the background.
 */
interface AuthResponse {
  ok: boolean;
  signedIn?: boolean;
  email?: string;
  /** AUTH_STATUS when signed in; absent if the usage request failed. */
  usage?: ServerUsage;
  usageError?: string;
  errorKind?: AuthErrorKind;
  error?: string;
}

/** Response returned after asking a question about the lecture. */
interface AskLectureResponse {
  ok: boolean;
  answer?: string;
  errorKind?: ServerErrorKind;
  error?: string;
}

/** Response containing the saved chat history for the active session. */
interface ChatHistoryResponse {
  ok: boolean;
  history?: ChatExchange[];
  error?: string;
}

/** Response containing practice topics derived from the lecture. */
interface QuizTopicsResponse {
  ok: boolean;
  enoughContent?: boolean;
  topics?: string[];
  quizSetId?: string;
  errorKind?: ServerErrorKind;
  error?: string;
}

/** Response containing a generated quiz question and its answer options. */
interface QuizQuestionResponse {
  ok: boolean;
  enoughContent?: boolean;
  question?: string;
  options?: QuizOption[];
  errorKind?: ServerErrorKind;
  error?: string;
}

/** Persisted snapshot of the current tab-capture state. */
interface CaptureRecord {
  mode: CaptureMode;
  status: CaptureStatus;
  tabId: number;
  updatedAt: number;
}
