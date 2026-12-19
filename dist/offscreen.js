import { AudioCaptureController } from "./offscreen/audioCaptureController.js";
import { ServerApi } from "./offscreen/serverApi.js";
import { StreamUploader } from "./offscreen/streamUploader.js";
import { BoardWatcher } from "./offscreen/boardWatcher.js";
import { BoardUploader } from "./offscreen/boardUploader.js";
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.target !== "offscreen") {
        return;
    }
    (async () => {
        if (message.type === "START_TAB_CAPTURE_INTERNAL") {
            if (!message.streamId) {
                return {
                    ok: false,
                    error: "Missing streamId",
                };
            }
            await AudioCaptureController.startTabCapture(message.streamId, message.boardCapture === true, message.boardDebugFrames === true);
            return { ok: true };
        }
        if (message.type === "PAUSE_TAB_CAPTURE_INTERNAL") {
            if (typeof message.discardAudioSince === "number") {
                AudioCaptureController.holdTabCapture(message.discardAudioSince);
            }
            else {
                AudioCaptureController.pauseTabCapture();
            }
            return { ok: true };
        }
        if (message.type === "RESUME_TAB_CAPTURE_INTERNAL") {
            if (!message.lectureSessionId) {
                return {
                    ok: false,
                    error: "Missing lecture session id",
                };
            }
            await AudioCaptureController.resumeTabCapture(message.lectureSessionId);
            return { ok: true };
        }
        if (message.type === "STOP_TAB_CAPTURE_INTERNAL") {
            await AudioCaptureController.stopTabCapture();
            return { ok: true };
        }
        // Audio and board in parallel; the background bounds the total wait.
        if (message.type === "FLUSH_AUDIO_INTERNAL") {
            const [, onScreen] = await Promise.all([
                AudioCaptureController.flushPendingAudio(),
                BoardWatcher.flush(),
            ]);
            return { ok: true, onScreen };
        }
        if (message.type === "BOARD_STATE_INTERNAL") {
            if (message.boardState) {
                BoardWatcher.setPageState(message.boardState, message.lectureSessionId);
            }
            return { ok: true };
        }
        if (message.type === "BOARD_SNAPSHOT_INTERNAL") {
            if (message.boardState) {
                BoardWatcher.takeSnapshot(message.boardState, message.lectureSessionId);
            }
            return { ok: true };
        }
        // The user turned board capture off; audio continues.
        if (message.type === "STOP_BOARD_CAPTURE_INTERNAL") {
            AudioCaptureController.stopBoardCapture();
            return { ok: true };
        }
        if (message.type === "ACCOUNT_CHANGED_INTERNAL") {
            StreamUploader.clearUploadBlock();
            BoardUploader.clearBlock();
            return { ok: true };
        }
        // Runs here because the service worker cannot wait this long for a fetch.
        if (message.type === "GENERATE_SUMMARY_INTERNAL") {
            return await ServerApi.summary(message.transcript ?? "");
        }
        return {
            ok: false,
            error: "Unknown offscreen message type",
        };
    })()
        .then(sendResponse)
        .catch((error) => {
        const message = error instanceof Error ? error.message : "Unexpected offscreen error";
        sendResponse({
            ok: false,
            error: message,
        });
    });
    return true;
});
