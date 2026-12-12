// Remembers which capture error the user was already shown, so the same
// problem is not announced again for every audio chunk. Kept in session
// storage because the service worker is restarted between chunks.

const SHOWN_ERROR_STORAGE_KEY = "lastShownCaptureError";

async function getShownError(): Promise<string | null> {
    const result = await chrome.storage.session.get(SHOWN_ERROR_STORAGE_KEY);
    const kind = result[SHOWN_ERROR_STORAGE_KEY];

    return typeof kind === "string" ? kind : null;
}

async function setShownError(errorKind: ServerErrorKind): Promise<void> {
    await chrome.storage.session.set({ [SHOWN_ERROR_STORAGE_KEY]: errorKind });
}

async function clearShownError(): Promise<void> {
    await chrome.storage.session.remove(SHOWN_ERROR_STORAGE_KEY);
}

export const CaptureErrorState = {
    getShownError,
    setShownError,
    clearShownError,
};
