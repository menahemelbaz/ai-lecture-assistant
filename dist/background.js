import { TranscriptStore } from "./background/transcriptStore.js";
import { SummaryClient } from "./background/summaryClient.js";
import { AskLectureClient } from "./background/askLectureClient.js";
import { QuizClient } from "./background/quizClient.js";
import { RecordingController } from "./background/recordingController.js";
import { ServerAuth } from "./background/serverAuth.js";
import { TabCaptureController } from "./background/tabCaptureController.js";
import { CaptureStore } from "./background/captureStore.js";
import { CaptureErrorState } from "./background/captureErrorState.js";
import { describeCaptureFailure, SIGN_IN_MESSAGE, UNEXPECTED_ERROR_MESSAGE, } from "./background/errorMessages.js";
import { runLongTask } from "./background/longTask.js";
import { BOARD_CAPTURE_STORAGE_KEY, isBoardCaptureEnabled, isBoardDebugFramesEnabled, isBoardSwitchOn, MAX_BOARD_UI_RECTS, } from "./config/board.js";
import { hasPrivacyConsent, PRIVACY_CONSENT_STORAGE_KEY } from "./config/privacy.js";
/**
 * Left over from earlier versions: the user's own OpenAI key and its consent
 * (1.x), and the 2.0.0 consent, which did not cover pictures of the video
 * (those users accept the current consent again).
 */
const OBSOLETE_STORAGE_KEYS = ["openaiApiKey", "privacyConsentAccepted", "privacyConsentServerV1"];
const OFFSCREEN_DOCUMENT_URL = chrome.runtime.getURL("offscreen.html");
const OPTIONS_PAGE_URL = chrome.runtime.getURL("dist/options/options.html");
/**
 * Sign-in messages are accepted only from the extension's own options page,
 * never from content scripts (whose sender URL is the web page).
 */
function isFromOptionsPage(sender) {
    if (sender.id !== chrome.runtime.id || !sender.url) {
        return false;
    }
    const url = new URL(sender.url);
    return `${url.origin}${url.pathname}` === OPTIONS_PAGE_URL;
}
function isFromOffscreenDocument(sender) {
    return sender.id === chrome.runtime.id && sender.url === OFFSCREEN_DOCUMENT_URL;
}
chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch((err) => {
    console.error("Failed to restrict local storage access:", err);
});
/**
 * Restores the persisted lecture state. The service worker is often stopped
 * between audio chunks, so every handler waits for this before it reads or
 * changes the transcript; otherwise the chunk that woke the worker is lost.
 */
const stateReady = TranscriptStore.loadTranscriptState()
    .then(() => RecordingController.restoreCaptureState())
    .then(() => stopCaptureWithoutConsent())
    .catch((err) => {
    console.error("Failed to initialize background state:", err);
});
chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === "install" || details.reason === "update") {
        chrome.storage.local.remove(OBSOLETE_STORAGE_KEYS).catch((err) => {
            console.error("Failed to remove obsolete settings:", err);
        });
    }
    // Let the user sign in and accept the privacy terms before the first use.
    if (details.reason === "install") {
        chrome.runtime.openOptionsPage();
    }
});
// Chrome closed during a recording: the lecture cannot be continued, because
// tab ids change, so its transcript, chat and details are deleted. Only on
// browser startup: a worker restart or an extension reload keeps them.
chrome.runtime.onStartup.addListener(() => {
    void (async () => {
        await stateReady;
        if (!(await CaptureStore.getCaptureState())) {
            await TranscriptStore.clearSession();
        }
    })().catch((error) => {
        console.error("Failed to clear the previous lecture on browser startup:", error);
    });
});
/**
 * Shows a capture problem in the lecture tab, once per distinct kind until a
 * chunk succeeds or recording is started again.
 */
async function showCaptureFailure(failure) {
    const activeTabId = TranscriptStore.getActiveTabId();
    if (activeTabId === null || (await CaptureErrorState.getShownError()) === failure.errorKind) {
        return;
    }
    try {
        await chrome.tabs.sendMessage(activeTabId, {
            type: "CAPTURE_ERROR",
            errorKind: failure.errorKind,
            text: describeCaptureFailure(failure),
        });
        await CaptureErrorState.setShownError(failure.errorKind);
    }
    catch {
        // The page may be reloading; the next failing chunk tries again.
    }
}
/**
 * Shows or removes the "no sound" notice in the lecture tab. Kept apart from
 * capture errors: it never changes which error was shown.
 */
async function updateSilenceNotice(silent, lectureSessionId) {
    const activeTabId = TranscriptStore.getActiveTabId();
    if (activeTabId === null || lectureSessionId !== TranscriptStore.getCurrentSessionId()) {
        return;
    }
    try {
        await chrome.tabs.sendMessage(activeTabId, { type: "AUDIO_SILENCE", silent });
    }
    catch {
        // The page may be reloading; the notice is only a hint.
    }
}
function isFiniteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
}
function isViewportRect(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const rect = value;
    return ([rect.x, rect.y, rect.width, rect.height].every(isFiniteNumber) &&
        rect.width >= 0 &&
        rect.height >= 0);
}
/** Accepts a page state only with the expected fields and finite numbers. */
function isBoardPageState(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const state = value;
    return (isViewportRect(state.rect) &&
        [
            state.sentAt,
            state.visibleFraction,
            state.innerWidth,
            state.innerHeight,
            state.devicePixelRatio,
            state.currentTime,
            state.playbackRate,
        ].every(isFiniteNumber) &&
        state.innerWidth > 0 &&
        state.innerHeight > 0 &&
        typeof state.paused === "boolean" &&
        Array.isArray(state.uiRects) &&
        state.uiRects.length <= MAX_BOARD_UI_RECTS &&
        state.uiRects.every((ui) => isViewportRect(ui) && (ui.kind === "panel" || ui.kind === "control")) &&
        typeof state.visibilityState === "string");
}
/** Ends capture, deletes the lecture data and removes the UI from the tab. */
async function stopCaptureInTab(tabId) {
    const stopResponse = await RecordingController.endRecording();
    if (!stopResponse.ok) {
        console.error("Error stopping recording:", stopResponse.error);
    }
    await CaptureErrorState.clearShownError();
    try {
        await chrome.tabs.sendMessage(tabId, { type: "CAPTURE_DISARMED" });
    }
    catch (error) {
        console.warn("Recording stopped, but the content script could not be notified:", error instanceof Error ? error.message : error);
    }
}
/**
 * A capture that survived a worker restart continues only with the current
 * privacy consent (normally withdrawing it already stopped the capture).
 */
async function stopCaptureWithoutConsent() {
    const capture = await CaptureStore.getCaptureState();
    if (capture && !(await hasPrivacyConsent())) {
        console.warn("Capture stopped: the privacy consent is missing.");
        await stopCaptureInTab(capture.tabId);
    }
}
/**
 * After the account is deleted: stop any active capture (removing its UI) and
 * delete the stored transcript and chat, then let the offscreen document drop
 * the previous account's state.
 */
async function endLectureAfterAccountDeletion() {
    const capture = await CaptureStore.getCaptureState();
    if (capture) {
        await stopCaptureInTab(capture.tabId);
    }
    else {
        // No capture: endRecording still clears a transcript left behind.
        await RecordingController.endRecording();
        await CaptureErrorState.clearShownError();
    }
    await TabCaptureController.notifyAccountChanged();
}
// Withdrawing consent on the options page stops an active capture.
chrome.storage.onChanged.addListener((changes, areaName) => {
    const change = changes[PRIVACY_CONSENT_STORAGE_KEY];
    if (areaName !== "local" || !change || change.newValue === true) {
        return;
    }
    void (async () => {
        await stateReady;
        const capture = await CaptureStore.getCaptureState();
        if (capture) {
            await stopCaptureInTab(capture.tabId);
        }
    })().catch((error) => {
        console.error("Failed to stop capture after consent was withdrawn:", error);
    });
});
// Turning "Read slides and board" off stops board capture at once; audio
// continues. Turning it on applies from the next capture the user starts
// (the tab's video is captured only when capture is armed).
chrome.storage.onChanged.addListener((changes, areaName) => {
    const change = changes[BOARD_CAPTURE_STORAGE_KEY];
    if (areaName !== "local" || !change || isBoardSwitchOn(change.newValue)) {
        return;
    }
    void (async () => {
        await stateReady;
        if (await CaptureStore.getCaptureState()) {
            await TabCaptureController.stopBoardCapture();
        }
    })().catch((error) => {
        console.error("Failed to stop board capture after it was turned off:", error);
    });
});
chrome.action.onClicked.addListener(async (tab) => {
    const tabId = tab.id;
    if (tabId === undefined) {
        console.error("Could not identify the clicked tab");
        return;
    }
    await stateReady;
    // A second click on the active tab disables capture and removes its UI.
    // Checked first: stopping must work without consent or a session.
    if (await RecordingController.isActiveRecordingTab(tabId)) {
        await stopCaptureInTab(tabId);
        return;
    }
    // A new capture needs explicit privacy consent and a signed-in user; the
    // options page shows which of the two is missing.
    if (!(await hasPrivacyConsent()) || !(await ServerAuth.getSession())) {
        await chrome.runtime.openOptionsPage();
        return;
    }
    // A first click arms capture before requesting the content-script UI.
    const startResponse = await RecordingController.beginRecordingForTab(tabId);
    if (!startResponse.ok) {
        console.error("Error arming tab capture from action click:", startResponse.error);
        return;
    }
    // The content script owns video detection and UI setup. Roll back capture
    // when the page has no video or the content script cannot be reached.
    try {
        const armResponse = await chrome.tabs.sendMessage(tabId, {
            type: "CAPTURE_ARMED",
        });
        const noVideo = armResponse && armResponse.ok === false && armResponse.error === "No video on page";
        if (noVideo) {
            // Avoid retaining offscreen resources without a video.
            await RecordingController.endRecording();
        }
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "Could not notify the content script";
        console.warn("Tab capture was armed, but the content script could not be notified:", message);
        // Prevent an armed capture session from remaining unusable in the background.
        await RecordingController.endRecording();
    }
});
// Releases capture state when the tab that owns the active session is closed.
chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
        await stateReady;
        if (!(await RecordingController.isActiveRecordingTab(tabId))) {
            return;
        }
        const stopResponse = await RecordingController.endRecording();
        if (!stopResponse.ok) {
            console.warn("Capture cleanup after closing the active tab reported an error:", stopResponse.error);
        }
        // Clear any error state so capture can start cleanly in another tab.
        await CaptureErrorState.clearShownError();
    })().catch((error) => {
        console.error("Failed to clean up after closing the active tab:", error);
    });
});
/**
 * Returns the active transcript for the requesting tab, or null when the tab
 * does not own the current session.
 */
async function getTranscriptForTab(requesterTabId) {
    const activeTabId = TranscriptStore.getActiveTabId();
    if (requesterTabId === undefined || requesterTabId !== activeTabId) {
        return null;
    }
    return TranscriptStore.getFullTranscript();
}
/**
 * Board capture: one final line telling the model what is on screen now, so
 * "this" or "the formula below" can be resolved. Sent with the request only,
 * never stored in the transcript.
 */
function describeOnScreen(onScreen) {
    const now = TranscriptStore.formatVideoTime(onScreen.videoTime);
    return onScreen.boardVideoTime === null
        ? `[On screen now at video time ${now}]`
        : `[On screen now at video time ${now}: Board ${TranscriptStore.formatVideoTime(onScreen.boardVideoTime)}]`;
}
const NO_SESSION_MESSAGE = "אין הרצאה פעילה בלשונית הזו.";
/** Requests whose error text is shown to the user (panels and options page). */
const USER_FACING_REQUESTS = [
    "ASK_LECTURE",
    "QUIZ_TOPICS",
    "QUIZ_QUESTION",
    "GENERATE_SUMMARY",
    "AUTH_SIGN_IN",
    "AUTH_SIGN_OUT",
    "AUTH_STATUS",
    "AUTH_DELETE_ACCOUNT",
];
const LECTURE_CHANGED_RESPONSE = {
    ok: false,
    error: "ההרצאה התחלפה בזמן ההכנה. אפשר לנסות שוב.",
};
/**
 * Runs a request that covers the lecture up to now: transcribes the audio
 * still buffered and reads the board on screen, then calls `run` with the
 * tab's transcript (null when the tab owns no session), plus a final
 * "[On screen now ...]" line while board capture is active. The result is dropped if the lecture changed in the
 * meantime, so an answer about one lecture never reaches another.
 */
async function runWithLatestTranscript(tabId, run) {
    if (!(await ServerAuth.getSession())) {
        return { ok: false, errorKind: "not_signed_in", error: SIGN_IN_MESSAGE };
    }
    return await runLongTask(async () => {
        const ownsSession = tabId !== undefined && tabId === TranscriptStore.getActiveTabId();
        const lectureSessionId = TranscriptStore.getCurrentSessionId();
        let onScreen = null;
        if (ownsSession) {
            onScreen = await TabCaptureController.flushPendingAudio();
            if (TranscriptStore.getCurrentSessionId() !== lectureSessionId) {
                return LECTURE_CHANGED_RESPONSE;
            }
        }
        const transcript = await getTranscriptForTab(tabId);
        const response = await run(transcript && onScreen ? `${transcript}\n\n${describeOnScreen(onScreen)}` : transcript);
        if (ownsSession && TranscriptStore.getCurrentSessionId() !== lectureSessionId) {
            return LECTURE_CHANGED_RESPONSE;
        }
        return response;
    });
}
// Routes messages received from content scripts and the offscreen document.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.target === "offscreen") {
        return;
    }
    (async () => {
        await stateReady;
        // Restore the UI after navigation when this tab still owns the session.
        if (msg && msg.type === "IS_TAB_ACTIVE") {
            const tabId = sender.tab?.id;
            if (tabId === undefined) {
                return { ok: true, active: false };
            }
            const active = await RecordingController.isActiveRecordingTab(tabId);
            return { ok: true, active };
        }
        // The offscreen document has no chrome.storage access, so it asks for
        // the session token. No other context may receive it.
        if (msg && msg.type === "GET_SESSION_TOKEN") {
            if (!isFromOffscreenDocument(sender)) {
                console.warn("Blocked an unauthorized session token request");
                return {
                    ok: false,
                    error: "Unauthorized session token request",
                };
            }
            const session = await ServerAuth.getSession();
            return { ok: true, sessionToken: session?.sessionToken ?? null };
        }
        // The server rejected the offscreen document's token (HTTP 401).
        if (msg && msg.type === "SESSION_REJECTED") {
            if (isFromOffscreenDocument(sender) && typeof msg.tokenFingerprint === "string") {
                await ServerAuth.clearSessionIfFingerprint(msg.tokenFingerprint);
            }
            return { ok: true };
        }
        // Google sign-in for the server, and account deletion.
        if (msg &&
            (msg.type === "AUTH_SIGN_IN" ||
                msg.type === "AUTH_SIGN_OUT" ||
                msg.type === "AUTH_STATUS" ||
                msg.type === "AUTH_DELETE_ACCOUNT")) {
            if (!isFromOptionsPage(sender)) {
                console.warn("Blocked an account request from outside the options page");
                return {
                    ok: false,
                    errorKind: "not_allowed",
                    error: "Not allowed",
                };
            }
            if (msg.type === "AUTH_STATUS") {
                return await ServerAuth.getStatus();
            }
            if (msg.type === "AUTH_DELETE_ACCOUNT") {
                const response = await ServerAuth.deleteAccount();
                if (response.ok) {
                    await endLectureAfterAccountDeletion();
                }
                return response;
            }
            const response = msg.type === "AUTH_SIGN_IN" ? await ServerAuth.signIn() : await ServerAuth.signOut();
            if (response.ok) {
                await CaptureErrorState.clearShownError();
                await TabCaptureController.notifyAccountChanged();
            }
            return response;
        }
        // Opens the extension options page on behalf of the content script,
        // which cannot call openOptionsPage() directly.
        if (msg && msg.type === "OPEN_OPTIONS") {
            chrome.runtime.openOptionsPage();
            return { ok: true };
        }
        if (msg && msg.type === "START_RECORDING") {
            const tabId = sender.tab?.id;
            if (tabId === undefined) {
                return {
                    ok: false,
                    error: "Could not identify the active tab",
                };
            }
            // Recording needs the current privacy consent; without it the capture
            // is ended, as when consent is withdrawn.
            if (!(await hasPrivacyConsent())) {
                if (await RecordingController.isActiveRecordingTab(tabId)) {
                    await stopCaptureInTab(tabId);
                }
                return {
                    ok: false,
                    error: "Accept the privacy terms in the extension's settings to record.",
                };
            }
            const lectureContext = msg.lectureContext;
            if (!lectureContext) {
                return {
                    ok: false,
                    error: "Lecture context was not provided",
                };
            }
            await CaptureErrorState.clearShownError();
            const response = await RecordingController.resumeRecordingForTab(tabId, lectureContext, {
                confirmNewSession: msg.confirmNewSession === true,
                resumeOnly: msg.resumeOnly === true,
                videoStartedAt: typeof msg.videoStartedAt === "number" && Number.isFinite(msg.videoStartedAt)
                    ? msg.videoStartedAt
                    : Date.now(),
            });
            // Tells the page to report the video's state for board capture.
            if (response.ok && !response.requiresSessionConfirmation) {
                response.boardCapture = await isBoardCaptureEnabled();
                response.boardDebugFrames = response.boardCapture && (await isBoardDebugFramesEnabled());
            }
            return response;
        }
        // Board capture: the recorded video's position and playback, from the
        // top frame of the tab that owns the current lecture session. A
        // snapshot also takes the board before one of our panels opens.
        if (msg && (msg.type === "BOARD_STATE" || msg.type === "BOARD_SNAPSHOT")) {
            const tabId = sender.tab?.id;
            const lectureSessionId = TranscriptStore.getCurrentSessionId();
            if (tabId === undefined ||
                sender.frameId !== 0 ||
                tabId !== TranscriptStore.getActiveTabId() ||
                lectureSessionId === null ||
                !isBoardPageState(msg.boardState) ||
                !(await RecordingController.isActiveRecordingTab(tabId)) ||
                !(await isBoardCaptureEnabled())) {
                return { ok: false, error: "Not accepted" };
            }
            if (msg.type === "BOARD_SNAPSHOT") {
                await TabCaptureController.takeBoardSnapshot(msg.boardState, lectureSessionId);
            }
            else {
                await TabCaptureController.forwardBoardState(msg.boardState, lectureSessionId);
            }
            return { ok: true };
        }
        if (msg && msg.type === "STOP_RECORDING") {
            return await RecordingController.pauseRecording();
        }
        // A transcribed chunk, tagged with the lecture session it was recorded
        // for; appendTranscript rejects it if that session is over. Success
        // (even with no speech in the chunk) re-arms the error banner.
        if (msg && msg.type === "TRANSCRIPT_CHUNK") {
            if (!isFromOffscreenDocument(sender)) {
                return { ok: false, error: "Not allowed" };
            }
            await CaptureErrorState.clearShownError();
            await TranscriptStore.appendTranscript(msg.text ?? "", msg.lectureSessionId);
            return { ok: true };
        }
        // Text read from the slide or board, tagged with its lecture session;
        // appendBoardText rejects it if that session is over. Board results
        // never change the capture error state.
        if (msg && msg.type === "BOARD_TEXT") {
            if (!isFromOffscreenDocument(sender)) {
                return { ok: false, error: "Not allowed" };
            }
            if (typeof msg.text === "string" && isFiniteNumber(msg.videoTime)) {
                await TranscriptStore.appendBoardText(msg.text, msg.videoTime, msg.lectureSessionId);
            }
            return { ok: true };
        }
        if (msg && msg.type === "TRANSCRIPTION_ERROR") {
            if (!isFromOffscreenDocument(sender)) {
                return { ok: false, error: "Not allowed" };
            }
            if (msg.errorKind) {
                await showCaptureFailure({
                    errorKind: msg.errorKind,
                    resetsAt: msg.resetsAt,
                    quota: msg.quota,
                });
            }
            return { ok: true };
        }
        // The offscreen document heard no sound for about a minute of capture,
        // or sound again after that.
        if (msg && msg.type === "AUDIO_SILENCE") {
            if (!isFromOffscreenDocument(sender)) {
                return { ok: false, error: "Not allowed" };
            }
            await updateSilenceNotice(msg.silent === true, msg.lectureSessionId);
            return { ok: true };
        }
        if (msg && msg.type === "ASK_LECTURE") {
            const question = msg.question?.trim();
            if (!question) {
                return {
                    ok: false,
                    error: "לא התקבלה שאלה תקינה.",
                };
            }
            const rejected = await AskLectureClient.checkQuestion(question);
            if (rejected) {
                return rejected;
            }
            return await runWithLatestTranscript(sender.tab?.id, (transcript) => {
                if (transcript === null) {
                    console.warn("ASK_LECTURE was sent without an active transcript session for this tab.");
                }
                return AskLectureClient.askLecture(question, transcript ?? "");
            });
        }
        // Persist completed exchanges only for the tab that owns the session.
        if (msg && msg.type === "SAVE_CHAT_MESSAGE") {
            const requesterTabId = sender.tab?.id;
            const activeTabId = TranscriptStore.getActiveTabId();
            const question = msg.question?.trim();
            const answer = msg.answer?.trim();
            if (requesterTabId === undefined || requesterTabId !== activeTabId) {
                return {
                    ok: false,
                    error: "No active session for this tab",
                };
            }
            if (!question || !answer) {
                return {
                    ok: false,
                    error: "Incomplete chat exchange",
                };
            }
            await TranscriptStore.appendChatExchange(question, answer);
            return { ok: true };
        }
        // Expose history only to the tab associated with the active session.
        if (msg && msg.type === "GET_CHAT_HISTORY") {
            const requesterTabId = sender.tab?.id;
            const activeTabId = TranscriptStore.getActiveTabId();
            if (requesterTabId === undefined || requesterTabId !== activeTabId) {
                return { ok: true, history: [] };
            }
            return {
                ok: true,
                history: TranscriptStore.getChatHistory(),
            };
        }
        // Start a practice set: topics plus the id that covers its questions.
        if (msg && msg.type === "QUIZ_TOPICS") {
            return await runWithLatestTranscript(sender.tab?.id, async (transcript) => transcript === null
                ? { ok: false, error: NO_SESSION_MESSAGE }
                : await QuizClient.fetchTopics(transcript));
        }
        // Generate a single question for the selected topic.
        if (msg && msg.type === "QUIZ_QUESTION") {
            const transcript = await getTranscriptForTab(sender.tab?.id);
            if (transcript === null) {
                return {
                    ok: false,
                    error: NO_SESSION_MESSAGE,
                };
            }
            const quizSetId = msg.quizSetId;
            if (typeof quizSetId !== "string" || !quizSetId.trim()) {
                return {
                    ok: false,
                    errorKind: "quiz_set_invalid",
                    error: "התרגול הזה כבר לא זמין. אפשר להתחיל תרגול חדש.",
                };
            }
            const topic = msg.topic?.trim();
            if (!topic) {
                return {
                    ok: false,
                    error: "לא נבחר נושא.",
                };
            }
            // Accept only a short list of short strings from the content script.
            const previousQuestions = Array.isArray(msg.previousQuestions)
                ? msg.previousQuestions
                    .filter((q) => typeof q === "string")
                    .slice(-10)
                    .map((q) => q.slice(0, 500))
                : [];
            return await runLongTask(() => QuizClient.fetchQuestion(quizSetId.trim(), transcript, topic, previousQuestions));
        }
        if (msg && msg.type === "GENERATE_SUMMARY") {
            return await runWithLatestTranscript(sender.tab?.id, async (transcript) => {
                if (transcript === null) {
                    return {
                        ok: false,
                        error: NO_SESSION_MESSAGE,
                    };
                }
                if (!transcript) {
                    return {
                        ok: false,
                        error: "עדיין אין תמלול לסיכום. אפשר להפעיל את הסרטון ואז לנסות שוב.",
                    };
                }
                return await SummaryClient.generateSummaryHtml(transcript);
            });
        }
        return {
            ok: false,
            error: "Unknown message type",
        };
    })()
        .then(sendResponse)
        .catch((err) => {
        console.error("Failed to handle a message:", err);
        const errorMessage = USER_FACING_REQUESTS.includes(msg?.type ?? "")
            ? UNEXPECTED_ERROR_MESSAGE
            : err instanceof Error
                ? err.message
                : "Unexpected background error";
        sendResponse({
            ok: false,
            error: errorMessage,
        });
    });
    return true;
});
