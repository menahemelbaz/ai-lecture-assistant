// Chrome stops an idle service worker after 30 s without events or extension
// API calls, even while a reply to a content script is still pending. A cheap
// API call every 20 s keeps it alive until the task settles.

const KEEP_ALIVE_INTERVAL_MS = 20_000;

export async function runLongTask<T>(task: () => Promise<T>): Promise<T> {
    const intervalId = setInterval(() => {
        void chrome.runtime.getPlatformInfo();
    }, KEEP_ALIVE_INTERVAL_MS);

    try {
        return await task();
    } finally {
        clearInterval(intervalId);
    }
}
