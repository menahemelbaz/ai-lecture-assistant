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
  | "GET_API_KEY"
  | "AUTH_SIGN_IN"
  | "AUTH_SIGN_OUT"
  | "AUTH_STATUS"
  | "START_TAB_CAPTURE_INTERNAL"
  | "PAUSE_TAB_CAPTURE_INTERNAL"
  | "RESUME_TAB_CAPTURE_INTERNAL"
  | "STOP_TAB_CAPTURE_INTERNAL";

// Capture state is persisted to survive service worker restarts.
type CaptureMode = "tab";
type CaptureStatus = "armed" | "recording" | "paused";

// Metadata identifying the lecture and its video source.
interface LectureContext {
  pageUrl: string;
  pageTitle: string;
  videoSrc: string | null;
  videoDuration: number | null;
}

// Represents an active lecture recording session.
interface LectureSession {
  id: string;
  tabId: number;
  context: LectureContext;
  startedAt: number;
}

// Represents a completed question-and-answer exchange in the lecture chat.
interface ChatExchange {
  question: string;
  answer: string;
}

// Represents one possible answer in a quiz question.
interface QuizOption {
  text: string;
  isCorrect: boolean;
  explanation: string;
}

// Message payload shared between extension contexts.
interface ExtensionMessage {
  type: ExtensionMessageType;
  target?: "offscreen";
  streamId?: string;
  question?: string;
  answer?: string;
  topic?: string;
  // Questions already shown in the current practice set, to avoid repeats.
  previousQuestions?: string[];
  text?: string;
  errorKind?: string;
  lectureContext?: LectureContext;
  confirmNewSession?: boolean;
}

// Response returned by recording lifecycle operations.
interface RecordingResponse {
  ok: boolean;
  info?: string;
  error?: string;
  requiresSessionConfirmation?: boolean;
  active?: boolean;
}

// Response returned after requesting a lecture summary.
interface SummaryResponse {
  ok: boolean;
  info?: string;
  error?: string;
  html?: string;
}

// Response returned by internal offscreen capture operations.
interface InternalCaptureResponse {
  ok: boolean;
  error?: string;
}

// Response carrying the stored OpenAI API key to a context without direct
// storage access (the offscreen document).
interface ApiKeyResponse {
  ok: boolean;
  apiKey?: string | null;
  error?: string;
}

// Why a sign-in or account request to the server failed.
// cancelled: the user closed the Google window; network: no answer from Google
// or the server; google_error: Google returned an error instead of a token;
// invalid_google_token: the server rejected the Google token; server_busy:
// the server is temporarily unavailable; server_error: any other server
// failure; not_allowed: the message did not come from the options page.
type AuthErrorKind =
  | "cancelled"
  | "network"
  | "google_error"
  | "invalid_google_token"
  | "server_busy"
  | "server_error"
  | "not_allowed";

// Today's usage and limits as returned by the server's GET /v1/usage.
interface ServerUsage {
  plan: string;
  day: string;
  resetsAt: string;
  audio: { usedSeconds: number; limitSeconds: number };
  aiActions: { used: number; limit: number };
  freeTierPaused: boolean;
  freeTierResetsAt?: string;
}

// Response to AUTH_SIGN_IN, AUTH_SIGN_OUT and AUTH_STATUS (options page only).
// The session token itself never leaves the background.
interface AuthResponse {
  ok: boolean;
  signedIn?: boolean;
  email?: string;
  // AUTH_STATUS when signed in; absent if the usage request failed.
  usage?: ServerUsage;
  usageError?: string;
  errorKind?: AuthErrorKind;
  error?: string;
}

// Response returned after asking a question about the lecture.
interface AskLectureResponse {
  ok: boolean;
  answer?: string;
  error?: string;
}

// Response containing the saved chat history for the active session.
interface ChatHistoryResponse {
  ok: boolean;
  history?: ChatExchange[];
  error?: string;
}

// Response containing practice topics derived from the lecture.
interface QuizTopicsResponse {
  ok: boolean;
  enoughContent?: boolean;
  topics?: string[];
  error?: string;
}

// Response containing a generated quiz question and its answer options.
interface QuizQuestionResponse {
  ok: boolean;
  enoughContent?: boolean;
  question?: string;
  options?: QuizOption[];
  error?: string;
}

// Persisted snapshot of the current tab-capture state.
interface CaptureRecord {
  mode: CaptureMode;
  status: CaptureStatus;
  tabId: number;
  updatedAt: number;
}