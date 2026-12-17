import { isBoardCaptureEnabled } from "../config/board.js";

/** Converts Chrome's callback-based messaging API into a typed Promise. */
function sendRuntimeMessage<T>(message: ExtensionMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: T) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve(response);
    });
  });
}

/** Checks whether the offscreen audio-capture document currently exists. */
async function hasOffscreenDocument(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({});

  return contexts.some((context) => context.contextType === "OFFSCREEN_DOCUMENT");
}

/** Creates the offscreen document only when no existing instance is available. */
async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture tab audio for lecture transcription",
  });
}

/** Closes the offscreen document when capture no longer requires it. */
async function closeOffscreenDocumentIfOpen(): Promise<void> {
  if (!(await hasOffscreenDocument())) {
    return;
  }

  await chrome.offscreen.closeDocument();
}

/** Initializes tab capture and forwards the generated stream ID to the offscreen document. */
async function startTabCapturePath(tabId: number): Promise<void> {
  await ensureOffscreenDocument();

  const streamId = await chrome.tabCapture.getMediaStreamId({
    targetTabId: tabId,
  });

  const response = await sendRuntimeMessage<InternalCaptureResponse>({
    type: "START_TAB_CAPTURE_INTERNAL",
    target: "offscreen",
    streamId,
    boardCapture: await isBoardCaptureEnabled(),
  });

  if (!response.ok) {
    throw new Error(response.error || "Failed to start offscreen tab capture");
  }
}

/**
 * With `discardAudioSince`, audio buffered from that time on is dropped: it
 * belongs to another video, not to the lecture being recorded.
 */
async function pauseTabCapturePath(discardAudioSince?: number): Promise<void> {
  const response = await sendRuntimeMessage<InternalCaptureResponse>({
    type: "PAUSE_TAB_CAPTURE_INTERNAL",
    target: "offscreen",
    discardAudioSince,
  });

  if (!response.ok) {
    throw new Error(response.error || "Failed to pause offscreen tab capture");
  }
}

/**
 * Starts (or continues) recording audio for a lecture session. Safe to send
 * while already recording: the offscreen document only switches to the new
 * session id and drops audio of the previous lecture.
 */
async function resumeTabCapturePath(lectureSessionId: string): Promise<void> {
  const response = await sendRuntimeMessage<InternalCaptureResponse>({
    type: "RESUME_TAB_CAPTURE_INTERNAL",
    target: "offscreen",
    lectureSessionId,
  });

  if (!response.ok) {
    throw new Error(response.error || "Failed to resume offscreen tab capture");
  }
}

/**
 * Stops audio capture and releases the offscreen document. The document is
 * closed even when it does not answer, so capture can never outlive a stop.
 */
async function stopTabCapturePath(): Promise<void> {
  try {
    const response = await sendRuntimeMessage<InternalCaptureResponse>({
      type: "STOP_TAB_CAPTURE_INTERNAL",
      target: "offscreen",
    });

    if (!response.ok) {
      throw new Error(response.error || "Failed to stop offscreen tab capture");
    }
  } finally {
    await closeOffscreenDocumentIfOpen();
  }
}

/** Upper bound for transcribing buffered audio before an AI request. */
const FLUSH_TIMEOUT_MS = 5000;

/**
 * Sends the buffered audio for transcription and waits for pending uploads, so
 * the next AI request covers what was just said. Best effort: it returns after
 * at most FLUSH_TIMEOUT_MS and never throws.
 */
async function flushPendingAudio(): Promise<void> {
  const flush = async (): Promise<void> => {
    if (await hasOffscreenDocument()) {
      await sendRuntimeMessage<InternalCaptureResponse>({
        type: "FLUSH_AUDIO_INTERNAL",
        target: "offscreen",
      });
    }
  };

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timeoutId = setTimeout(resolve, FLUSH_TIMEOUT_MS);
  });

  try {
    await Promise.race([flush(), timeout]);
  } catch (error) {
    console.warn("Could not flush buffered audio:", error);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Passes the page's video state to the offscreen board watcher. Best effort:
 * a lost state only means one check is skipped.
 */
async function forwardBoardState(
  boardState: BoardPageState,
  lectureSessionId: string,
): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await sendRuntimeMessage<InternalCaptureResponse>({
        type: "BOARD_STATE_INTERNAL",
        target: "offscreen",
        boardState,
        lectureSessionId,
      });
    }
  } catch (error) {
    console.debug("Could not forward the board state:", error);
  }
}

/**
 * Runs the summary request in the offscreen document: it can take over 30 s,
 * and Chrome terminates a service worker whose fetch takes that long.
 * Returns null when there is no offscreen document (capture is not active), or
 * when it was closed before the summary arrived.
 */
async function requestSummary(transcript: string): Promise<ServerResult<string> | null> {
  if (!(await hasOffscreenDocument())) {
    return null;
  }

  try {
    const result = await sendRuntimeMessage<ServerResult<string> | undefined>({
      type: "GENERATE_SUMMARY_INTERNAL",
      target: "offscreen",
      transcript,
    });

    return result ?? null;
  } catch (error) {
    console.warn("The offscreen document did not return a summary:", error);
    return null;
  }
}

/**
 * Tells the offscreen document that the user signed in or out, so a quota
 * reached by the previous account no longer holds back uploads.
 */
async function notifyAccountChanged(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await sendRuntimeMessage<InternalCaptureResponse>({
        type: "ACCOUNT_CHANGED_INTERNAL",
        target: "offscreen",
      });
    }
  } catch (error) {
    console.warn("Could not notify the offscreen document:", error);
  }
}

export const TabCaptureController = {
  hasOffscreenDocument,
  startTabCapturePath,
  pauseTabCapturePath,
  resumeTabCapturePath,
  stopTabCapturePath,
  flushPendingAudio,
  forwardBoardState,
  requestSummary,
  notifyAccountChanged,
};
