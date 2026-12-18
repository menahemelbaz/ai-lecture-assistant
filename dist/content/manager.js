"use strict";
/** Defines how long a video event may follow a click and still be user-initiated. */
const CLICK_TO_VIDEO_EVENT = 2000;
/** Delays pause handling to ignore brief playback interruptions. */
const PAUSE_CONFIRMATION = 1000;
/** How long after playback began it still counts as the start of a new video. */
const NEW_VIDEO_WINDOW = 10000;
const DIFFERENT_LECTURE_NOTICE = "Transcription is paused because this video is a different lecture. " +
    "It continues when you return to the original lecture.";
/** Shown when the recorded video plays muted, or when capture hears no sound. */
const SILENCE_NOTICE = "No sound detected. Is the video muted in the player?";
let lastClickTime = 0;
/** The muted-player hint is shown for the current mute. */
let mutedHintShown = false;
/**
 * Capture waits for the recorded lecture: the tab shows a different one, or
 * the page was just loaded. Playback then resumes capture without a click, but
 * only if the background recognizes the recorded lecture.
 */
let waitingForRecordedLecture = false;
/** The video whose audio is being recorded. */
let recordedVideo = null;
/** The YouTube video id sent with the last start request. */
let lastRequestedVideoId = null;
/** When each video element began playing its current source. */
const playbackStartTimes = new WeakMap();
const videosWithPlayListener = new WeakSet();
const videosWithPauseListener = new WeakSet();
const videosStartedAfterUserClick = new WeakSet();
const videosWithPendingStartRequest = new WeakSet();
const pauseTimeouts = new WeakMap();
function markUserClick() {
    lastClickTime = Date.now();
}
function didUserClickRecently() {
    const timeSinceLastClick = Date.now() - lastClickTime;
    return timeSinceLastClick <= CLICK_TO_VIDEO_EVENT;
}
function consumeLastClick() {
    lastClickTime = 0;
}
/** Builds the metadata used to identify the current lecture session. */
function getLectureContext(video) {
    const duration = video.duration;
    return {
        pageUrl: window.location.href,
        pageTitle: document.title,
        videoSrc: video.currentSrc || video.src || null,
        videoDuration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    };
}
/**
 * YouTube changes the video without a page load, and the address may change
 * only after the new video is already playing.
 */
function getYouTubeId() {
    const isYouTube = /(^|\.)youtube\.com$/.test(window.location.hostname);
    return isYouTube ? new URLSearchParams(window.location.search).get("v") : null;
}
/**
 * When the current video started, for discarding audio recorded since then. A
 * start long ago belongs to a lecture already being recorded, so only now is
 * it known to be a different one.
 */
function getVideoStartTime(video) {
    const now = Date.now();
    const startedAt = playbackStartTimes.get(video) ?? now;
    return now - startedAt <= NEW_VIDEO_WINDOW ? startedAt : now;
}
function isMuted(video) {
    return video.muted || video.volume === 0;
}
/**
 * A video muted in the player gives the tab capture only silence, so the hint
 * is shown at once (at play start and on mute) instead of after the offscreen
 * silence check. Unmuting removes it.
 */
function updateMutedHint(video, { playbackStarted = false } = {}) {
    if (video !== recordedVideo) {
        return;
    }
    if (!isMuted(video)) {
        if (mutedHintShown) {
            mutedHintShown = false;
            ContentUI.dismissSilenceNotice();
        }
        return;
    }
    if (video.paused || video.ended || waitingForRecordedLecture) {
        return;
    }
    if (mutedHintShown && !playbackStarted) {
        return;
    }
    mutedHintShown = true;
    ContentUI.showSilenceNotice(SILENCE_NOTICE);
}
function setWaitingForRecordedLecture(waiting) {
    waitingForRecordedLecture = waiting;
    // No frames of a video that is not the recorded lecture.
    if (waiting) {
        BoardState.stop();
    }
    Controller.setCaptureHeld(waiting);
}
/**
 * A page can replace the recorded video with a new element that plays by
 * itself. Its audio would be recorded, so it is treated like user playback.
 */
function replacesRecordedVideo(video) {
    return (recordedVideo !== null &&
        recordedVideo !== video &&
        (!recordedVideo.isConnected || recordedVideo.ended));
}
/**
 * Requests recording while preventing duplicate requests for the same video.
 * With `resumeOnly` the user is never asked anything: capture continues if this
 * is the recorded lecture and otherwise stays paused.
 */
function requestRecordingStart(video, { confirmNewSession = false, resumeOnly = false } = {}) {
    if (videosWithPendingStartRequest.has(video)) {
        return;
    }
    videosWithPendingStartRequest.add(video);
    lastRequestedVideoId = getYouTubeId();
    chrome.runtime.sendMessage({
        type: "START_RECORDING",
        lectureContext: getLectureContext(video),
        confirmNewSession,
        resumeOnly,
        videoStartedAt: getVideoStartTime(video),
    }, (response) => {
        videosWithPendingStartRequest.delete(video);
        if (chrome.runtime.lastError) {
            console.warn(chrome.runtime.lastError.message);
            videosStartedAfterUserClick.delete(video);
            return;
        }
        if (response?.ok) {
            recordedVideo = video;
            videosStartedAfterUserClick.add(video);
            setWaitingForRecordedLecture(false);
            ContentUI.dismissCaptureNotice();
            updateMutedHint(video, { playbackStarted: true });
            if (response.boardCapture) {
                BoardState.track(video, response.boardDebugFrames === true);
            }
            else {
                BoardState.stop();
            }
        }
        if (response?.requiresSessionConfirmation) {
            // The background has already paused capture.
            setWaitingForRecordedLecture(true);
            const confirmed = window.confirm("A new lecture was detected. Transcription is paused.\n\n" +
                "Starting a new session will permanently delete " +
                "the current transcript.\n\n" +
                "Do you want to continue?");
            if (confirmed) {
                requestRecordingStart(video, { confirmNewSession: true });
            }
            else {
                videosStartedAfterUserClick.delete(video);
                ContentUI.showCaptureNotice(DIFFERENT_LECTURE_NOTICE);
            }
            return;
        }
        // YouTube keeps the existing page DOM during navigation. Clear the
        // rendered chat only after the confirmed session switch succeeds.
        if (response?.ok && confirmNewSession) {
            Controller.clearChatMessages();
        }
        // Reset the state so a later user-initiated playback can retry.
        if (!response?.ok) {
            videosStartedAfterUserClick.delete(video);
        }
    });
}
/** Starts recording when capture is armed while the video is already playing. */
function startRecordingIfVideoIsAlreadyPlaying() {
    const video = document.querySelector("video");
    if (!video || video.paused || video.ended) {
        return false;
    }
    videosStartedAfterUserClick.add(video);
    consumeLastClick();
    console.log("Tab capture was armed while the video was already playing. " + "Sending START_RECORDING.");
    requestRecordingStart(video);
    return true;
}
// Track page clicks so nearby video events can be identified as user actions.
document.addEventListener("click", markUserClick, true);
// Handles extension activation, deactivation, and error messages from the background.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "CAPTURE_ARMED") {
        // Avoid activating the extension UI when the page has no video.
        if (!ContentUI.hasVideo()) {
            window.alert("No video was detected on this page.");
            sendResponse({
                ok: false,
                error: "No video on page",
            });
            return true;
        }
        ContentUI.showExtensionButtons();
        const recordingRequested = startRecordingIfVideoIsAlreadyPlaying();
        sendResponse({
            ok: true,
            info: recordingRequested
                ? "Recording requested for the playing video"
                : "Buttons shown and waiting for the video to play",
        });
        return true;
    }
    if (message.type === "CAPTURE_DISARMED") {
        recordedVideo = null;
        mutedHintShown = false;
        BoardState.stop();
        setWaitingForRecordedLecture(false);
        ContentUI.hideExtensionButtons();
        sendResponse({
            ok: true,
            info: "Extension UI removed",
        });
        return true;
    }
    // A transcription error surfaced from the offscreen document. The
    // background sends a ready-to-show message; display it to the user.
    if (message.type === "CAPTURE_ERROR") {
        if (message.text) {
            ContentUI.showCaptureError(message.text, message.errorKind);
        }
        sendResponse({
            ok: true,
            info: "Capture error shown",
        });
        return true;
    }
    // About a minute of captured audio had no sound, or sound arrived again.
    // A muted player keeps its own hint until it is unmuted.
    if (message.type === "AUDIO_SILENCE") {
        if (message.silent === true) {
            ContentUI.showSilenceNotice(SILENCE_NOTICE);
        }
        else if (!(recordedVideo && isMuted(recordedVideo))) {
            ContentUI.dismissSilenceNotice();
        }
        sendResponse({ ok: true });
        return true;
    }
    return undefined;
});
window.Manager = {
    async setupExtension() {
        Buttons.createButtons();
        Controller.onClick();
    },
    // The page was reloaded or changed while its video is already playing. Ask
    // the background: it may be a different lecture than the one recorded.
    continueRestoredPlayback(video) {
        videosStartedAfterUserClick.add(video);
        requestRecordingStart(video);
    },
    // After a page load: continue by itself if the recorded lecture plays.
    waitForRecordedLecture() {
        setWaitingForRecordedLecture(true);
    },
    // Called on page changes: notices a YouTube video switch whose address
    // changed only after playback had already started.
    checkLectureChange(video) {
        const videoId = getYouTubeId();
        if (videoId === null ||
            lastRequestedVideoId === null ||
            videoId === lastRequestedVideoId ||
            video.paused ||
            video.ended) {
            return;
        }
        if (waitingForRecordedLecture) {
            requestRecordingStart(video, { resumeOnly: true });
        }
        else if (videosStartedAfterUserClick.has(video)) {
            requestRecordingStart(video);
        }
    },
    startRecordingOnPlay(video) {
        // Prevent multiple playing listeners from being attached to the same video.
        if (videosWithPlayListener.has(video)) {
            return;
        }
        videosWithPlayListener.add(video);
        // Muting or unmuting the recorded video in the player.
        video.addEventListener("volumechange", () => {
            updateMutedHint(video);
        });
        // A new source in the same element is a new playback start.
        video.addEventListener("loadstart", () => {
            playbackStartTimes.delete(video);
        });
        // Start recording only after playback initiated by a recent user action.
        video.addEventListener("playing", () => {
            if (!playbackStartTimes.has(video)) {
                playbackStartTimes.set(video, Date.now());
            }
            const wasAlreadyStartedByUser = videosStartedAfterUserClick.has(video);
            if (!wasAlreadyStartedByUser) {
                if (!didUserClickRecently() && !replacesRecordedVideo(video)) {
                    if (waitingForRecordedLecture) {
                        requestRecordingStart(video, { resumeOnly: true });
                        return;
                    }
                    console.log("Ignoring playing event because no recent user click was detected.");
                    return;
                }
                videosStartedAfterUserClick.add(video);
                consumeLastClick();
            }
            console.log("Video is playing after user click. Sending START_RECORDING.");
            requestRecordingStart(video);
        });
    },
    stopRecordingOnPause(video) {
        // Prevent multiple pause listeners from being attached to the same video.
        if (videosWithPauseListener.has(video)) {
            return;
        }
        videosWithPauseListener.add(video);
        video.addEventListener("pause", () => {
            if (!videosStartedAfterUserClick.has(video)) {
                console.log("Ignoring pause event because the video was not user-started.");
                return;
            }
            if (!didUserClickRecently()) {
                console.log("Ignoring pause event because no recent user click was detected.");
                return;
            }
            consumeLastClick();
            console.log("Video pause event detected after user click. Waiting before stopping.");
            const existingTimeoutId = pauseTimeouts.get(video);
            if (existingTimeoutId !== undefined) {
                window.clearTimeout(existingTimeoutId);
            }
            // Confirm that playback remains paused before stopping the recording.
            const timeoutId = window.setTimeout(() => {
                if (!video.paused) {
                    console.log("Video resumed quickly. Ignoring pause event.");
                    return;
                }
                console.log("Video is still paused. Sending STOP_RECORDING.");
                chrome.runtime.sendMessage({
                    type: "STOP_RECORDING",
                }, (response) => {
                    if (chrome.runtime.lastError) {
                        console.warn(chrome.runtime.lastError.message);
                        return;
                    }
                    if (!response?.ok && response?.error) {
                        console.warn(response.error);
                    }
                });
            }, PAUSE_CONFIRMATION);
            pauseTimeouts.set(video, timeoutId);
        });
    },
};
