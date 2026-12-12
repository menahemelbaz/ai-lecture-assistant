// Promise wrapper for messages from the offscreen document to the background.
export function sendToBackground<T = unknown>(message: ExtensionMessage): Promise<T> {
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
