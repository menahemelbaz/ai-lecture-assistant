"use strict";
/** Tracks the video element currently connected to the recording listeners. */
let currentVideo = null;
/** Prevents the floating controls from being created more than once. */
let areButtonsCreated = false;
function findVideoElement() {
    return document.querySelector("video");
}
/** Connects recording listeners whenever a new video element is detected. */
function attachRecordingListeners(video) {
    if (currentVideo === video) {
        return;
    }
    currentVideo = video;
    Manager.startRecordingOnPlay(video);
    Manager.stopRecordingOnPause(video);
    // Keeps the "Transcribing / Paused" indicators in sync with playback.
    const updatePlayback = () => {
        if (currentVideo === video) {
            Controller.setPlaybackState(!video.paused && !video.ended);
        }
    };
    video.addEventListener("playing", updatePlayback);
    video.addEventListener("pause", updatePlayback);
    video.addEventListener("ended", updatePlayback);
    updatePlayback();
}
/** Creates the extension controls once after capture is activated or restored. */
function showExtensionButtons() {
    if (areButtonsCreated) {
        return;
    }
    Manager.setupExtension();
    areButtonsCreated = true;
}
/** Removes every injected UI element so stale session content cannot reappear. */
function hideExtensionButtons() {
    const ids = [
        "wrapper-main-button",
        "lecture-chat-panel",
        "lecture-quiz-panel",
        "lecture-summary-panel",
        "lecture-capture-error",
    ];
    for (const id of ids) {
        const element = document.getElementById(id);
        if (element) {
            element.remove();
        }
    }
    areButtonsCreated = false;
}
function hasVideo() {
    return findVideoElement() !== null;
}
/** Removes the capture-error banner if it is currently shown. */
function dismissCaptureError() {
    const banner = document.getElementById("lecture-capture-error");
    if (banner) {
        banner.remove();
    }
}
/**
 * The options page holds sign-in and today's usage. Content scripts cannot open
 * it themselves, so the background does.
 */
function openOptionsPage() {
    chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" }, () => {
        void chrome.runtime.lastError;
    });
}
/**
 * Builds the banner shared by capture errors and notices. It stays until the
 * user dismisses it; `action` adds a button under the text.
 */
function showCaptureBanner(message, kind, action) {
    // Reuse a single banner element so repeated errors don't stack.
    dismissCaptureError();
    const banner = document.createElement("div");
    banner.id = "lecture-capture-error";
    banner.dataset.kind = kind;
    const icon = document.createElement("span");
    icon.className = "lecture-error-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "!";
    const body = document.createElement("div");
    body.className = "lecture-error-body";
    const text = document.createElement("p");
    text.className = "lecture-error-text";
    text.textContent = message;
    body.appendChild(text);
    if (action) {
        const actionButton = document.createElement("button");
        actionButton.className = "lecture-error-action";
        actionButton.type = "button";
        actionButton.textContent = action.label;
        actionButton.addEventListener("click", action.onClick);
        body.appendChild(actionButton);
    }
    const closeButton = document.createElement("button");
    closeButton.className = "lecture-error-close";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Dismiss");
    closeButton.textContent = "✕";
    closeButton.addEventListener("click", dismissCaptureError);
    banner.appendChild(icon);
    banner.appendChild(body);
    banner.appendChild(closeButton);
    document.body.appendChild(banner);
    return banner;
}
/** Describes a transcription problem, with a shortcut to the options page. */
function showCaptureError(message, errorKind) {
    showCaptureBanner(message, "error", {
        label: errorKind === "not_signed_in" ? "Sign in with Google" : "Open settings",
        onClick: openOptionsPage,
    });
}
/** Information about capture that is not a problem to fix in the settings. */
function showCaptureNotice(message) {
    showCaptureBanner(message, "notice");
}
/** Removes a notice that no longer applies; errors stay until dismissed. */
function dismissCaptureNotice() {
    const banner = document.getElementById("lecture-capture-error");
    if (banner?.dataset.kind === "notice") {
        banner.remove();
    }
}
/**
 * The "no sound" notice. It never replaces a capture error: that error would
 * not be shown again until a chunk is transcribed, and silent audio is not sent.
 */
function showSilenceNotice(message) {
    const banner = document.getElementById("lecture-capture-error");
    if (banner?.dataset.kind === "error") {
        return;
    }
    showCaptureBanner(message, "notice").dataset.notice = "silence";
}
/** Removes the "no sound" notice, but no other notice or error. */
function dismissSilenceNotice() {
    const banner = document.getElementById("lecture-capture-error");
    if (banner?.dataset.notice === "silence") {
        banner.remove();
    }
}
// Exposes content-script UI controls to the extension message handlers.
window.ContentUI = {
    showExtensionButtons,
    hideExtensionButtons,
    hasVideo,
    showCaptureError,
    showCaptureNotice,
    dismissCaptureNotice,
    showSilenceNotice,
    dismissSilenceNotice,
    openOptionsPage,
};
/** Pauses background capture when the restored page has no active playback. */
function alignCaptureToPausedVideo() {
    chrome.runtime.sendMessage({ type: "STOP_RECORDING" }, () => {
        // Read lastError to suppress warnings for this best-effort request.
        void chrome.runtime.lastError;
    });
}
/** Restores the extension UI and synchronizes capture after a page refresh. */
function restoreActiveState() {
    chrome.runtime.sendMessage({ type: "IS_TAB_ACTIVE" }, (response) => {
        if (chrome.runtime.lastError) {
            return;
        }
        if (!response?.active) {
            return;
        }
        showExtensionButtons();
        const video = findVideoElement();
        // Continue an active playback session or pause capture until playback resumes.
        if (video && !video.paused && !video.ended) {
            Manager.continueRestoredPlayback(video);
        }
        else {
            alignCaptureToPausedVideo();
            Manager.waitForRecordedLecture();
        }
    });
}
/** Attaches listeners automatically without creating the extension controls. */
function detectVideo() {
    const video = findVideoElement();
    if (!video) {
        return;
    }
    attachRecordingListeners(video);
    Manager.checkLectureChange(video);
}
// Detect a video already present when the content script loads.
detectVideo();
// Restore the controls when the tab remains active after a refresh.
restoreActiveState();
/** Watch dynamic pages for video elements added after the initial load. */
const observer = new MutationObserver(() => {
    detectVideo();
});
observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
});
