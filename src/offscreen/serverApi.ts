// The offscreen document's server client. This context has no chrome.storage,
// so the session token is requested from the background for every call and is
// never kept.

import { createServerClient } from "../config/serverClient.js";
import { fingerprintToken } from "../config/tokenFingerprint.js";
import { sendToBackground } from "./backgroundMessages.js";

async function getToken(): Promise<string | null> {
    const response = await sendToBackground<SessionTokenResponse>({
        type: "GET_SESSION_TOKEN",
    });

    if (!response?.ok) {
        throw new Error("Session token request failed");
    }

    return response.sessionToken ?? null;
}

export const ServerApi = createServerClient({
    getToken,
    // The background compares the fingerprint with its stored token, so a late
    // 401 cannot clear a newer sign-in. The token itself is not sent back.
    async onRejected(token) {
        await sendToBackground({
            type: "SESSION_REJECTED",
            tokenFingerprint: await fingerprintToken(token),
        });
    },
});
