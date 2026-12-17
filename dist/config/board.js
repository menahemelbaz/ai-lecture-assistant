// Board capture (2.1.0): reads the slide / whiteboard / tablet content of the
// recorded video and adds it to the transcript. Off for users until the
// consent and privacy work (phase B3) is done.
/** The release switch. While false, only the dev override below turns it on. */
export const BOARD_CAPTURE_ENABLED = false;
/**
 * Dev override for testing: in the service worker console run
 * `chrome.storage.local.set({ boardCaptureDev: true })`. Read when capture
 * starts, so it applies from the next armed capture.
 */
export const BOARD_CAPTURE_DEV_STORAGE_KEY = "boardCaptureDev";
/** Background only: the offscreen document and content scripts have no access. */
export async function isBoardCaptureEnabled() {
    if (BOARD_CAPTURE_ENABLED) {
        return true;
    }
    try {
        const result = await chrome.storage.local.get(BOARD_CAPTURE_DEV_STORAGE_KEY);
        return result[BOARD_CAPTURE_DEV_STORAGE_KEY] === true;
    }
    catch {
        return false;
    }
}
