"use strict";
const API_KEY_STORAGE_KEY = "openaiApiKey";
const PRIVACY_CONSENT_STORAGE_KEY = "privacyConsentAccepted";
// How long the primary button shows the "Saved ✓" confirmation.
const SAVED_FEEDBACK_MS = 1600;
/**
 * Show a status message with a success or error style.
 */
function showStatus(message, kind) {
    const status = document.getElementById("status-message");
    if (!status) {
        return;
    }
    status.textContent = message;
    status.classList.remove("success", "error");
    status.classList.add(kind);
}
/**
 * Reflect whether a key is currently saved: the header connection badge, the
 * primary button label, and whether the Remove button is shown at all.
 */
function reflectKeyPresence(isSet) {
    const badge = document.getElementById("connection-badge");
    if (badge) {
        badge.textContent = isSet ? "Connected" : "Not connected";
        badge.classList.toggle("is-connected", isSet);
    }
    const saveButton = document.getElementById("save-button");
    if (saveButton && !saveButton.classList.contains("is-saved")) {
        saveButton.textContent = isSet ? "Update key" : "Save API key";
    }
    const clearButton = document.getElementById("clear-button");
    if (clearButton) {
        clearButton.hidden = !isSet;
    }
}
/**
 * Briefly show a "Saved ✓" confirmation on the primary button, then restore it.
 */
function flashSaved() {
    const saveButton = document.getElementById("save-button");
    if (!saveButton) {
        return;
    }
    saveButton.classList.add("is-saved");
    saveButton.textContent = "Saved ✓";
    setTimeout(() => {
        saveButton.classList.remove("is-saved");
        saveButton.textContent = "Update key";
    }, SAVED_FEEDBACK_MS);
}
/**
 * Basic shape check: OpenAI keys start with "sk-". This is a format check only,
 * not a validity check against the API.
 */
function looksLikeApiKey(value) {
    return value.startsWith("sk-") && value.length > 20;
}
/**
 * Load the saved key and privacy-consent state when the page opens.
 */
async function loadSavedKey() {
    try {
        const result = await chrome.storage.local.get([
            API_KEY_STORAGE_KEY,
            PRIVACY_CONSENT_STORAGE_KEY,
        ]);
        const savedKey = result[API_KEY_STORAGE_KEY];
        const isSet = typeof savedKey === "string" && savedKey.length > 0;
        const input = document.getElementById("api-key-input");
        if (input && isSet) {
            input.value = savedKey;
        }
        const consentCheckbox = document.getElementById("privacy-consent");
        if (consentCheckbox) {
            consentCheckbox.checked =
                result[PRIVACY_CONSENT_STORAGE_KEY] === true;
        }
        reflectKeyPresence(isSet);
    }
    catch (err) {
        console.error("Error loading saved settings:", err);
    }
}
/**
 * Save the entered key after privacy consent has been accepted.
 */
async function saveKey() {
    const input = document.getElementById("api-key-input");
    const consentCheckbox = document.getElementById("privacy-consent");
    const key = input.value.trim();
    if (!consentCheckbox?.checked) {
        showStatus("Please review and accept the privacy disclosure before saving.", "error");
        return;
    }
    if (!key) {
        showStatus("Please enter a key.", "error");
        return;
    }
    if (!looksLikeApiKey(key)) {
        showStatus("This does not look like a valid key. OpenAI keys start with sk-.", "error");
        return;
    }
    try {
        await chrome.storage.local.set({
            [API_KEY_STORAGE_KEY]: key,
            [PRIVACY_CONSENT_STORAGE_KEY]: true,
        });
        showStatus("API key saved successfully.", "success");
        reflectKeyPresence(true);
        flashSaved();
    }
    catch (err) {
        console.error("Error saving key:", err);
        showStatus("Error saving the key.", "error");
    }
}
/**
 * Remove the saved key.
 */
async function clearKey() {
    try {
        await chrome.storage.local.remove(API_KEY_STORAGE_KEY);
        const input = document.getElementById("api-key-input");
        input.value = "";
        showStatus("API key removed.", "success");
        reflectKeyPresence(false);
    }
    catch (err) {
        console.error("Error clearing key:", err);
        showStatus("Error removing the key.", "error");
    }
}
/**
 * Toggle showing the key as plain text.
 */
function toggleVisibility() {
    const input = document.getElementById("api-key-input");
    input.type = input.type === "password" ? "text" : "password";
}
// ---- Account (Google sign-in for the server) ----
// The background does the sign-in and holds the session token; this page only
// sends AUTH_* messages and shows the email and today's usage.
function sendAuthMessage(type) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type }, (response) => {
            if (chrome.runtime.lastError || !response) {
                resolve({
                    ok: false,
                    error: chrome.runtime.lastError?.message ??
                        "No response from the extension.",
                });
                return;
            }
            resolve(response);
        });
    });
}
function showAccountStatus(message, kind) {
    const status = document.getElementById("account-status");
    if (!status) {
        return;
    }
    status.textContent = message;
    status.classList.remove("success", "error");
    if (kind) {
        status.classList.add(kind);
    }
}
function formatMinutes(seconds) {
    const minutes = seconds / 60;
    return minutes < 10 ? minutes.toFixed(1).replace(/\.0$/, "") : String(Math.round(minutes));
}
function setBar(id, used, limit) {
    const bar = document.getElementById(id);
    if (!bar) {
        return;
    }
    const ratio = limit > 0 ? Math.min(1, used / limit) : 1;
    bar.style.width = `${Math.round(ratio * 100)}%`;
    bar.classList.toggle("is-full", ratio >= 1);
}
function formatResetTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return date.toLocaleString(undefined, {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
    });
}
function renderUsage(usage, usageError) {
    const container = document.getElementById("account-usage");
    if (!container) {
        return;
    }
    if (!usage) {
        container.hidden = true;
        if (usageError) {
            showAccountStatus(usageError, "error");
        }
        return;
    }
    container.hidden = false;
    const audio = document.getElementById("usage-audio");
    if (audio) {
        audio.textContent = `${formatMinutes(usage.audio.usedSeconds)} / ${formatMinutes(usage.audio.limitSeconds)} min`;
    }
    setBar("usage-audio-bar", usage.audio.usedSeconds, usage.audio.limitSeconds);
    const actions = document.getElementById("usage-actions");
    if (actions) {
        actions.textContent = `${usage.aiActions.used} / ${usage.aiActions.limit}`;
    }
    setBar("usage-actions-bar", usage.aiActions.used, usage.aiActions.limit);
    const reset = document.getElementById("usage-reset");
    if (reset) {
        const resetAt = formatResetTime(usage.resetsAt);
        reset.textContent = usage.freeTierPaused
            ? "The free tier is paused for this month because of high demand."
            : resetAt
                ? `Resets ${resetAt} (midnight Israel time).`
                : "";
    }
}
function renderAccount(response) {
    const signedIn = response.ok && response.signedIn === true;
    const badge = document.getElementById("account-badge");
    if (badge) {
        badge.textContent = signedIn ? "Signed in" : "Signed out";
        badge.classList.toggle("is-connected", signedIn);
    }
    const signedOutView = document.getElementById("account-signed-out");
    const signedInView = document.getElementById("account-signed-in");
    if (signedOutView) {
        signedOutView.hidden = signedIn;
    }
    if (signedInView) {
        signedInView.hidden = !signedIn;
    }
    const email = document.getElementById("account-email");
    if (email) {
        email.textContent = signedIn ? response.email ?? "" : "";
    }
    if (signedIn) {
        renderUsage(response.usage, response.usageError);
    }
}
async function refreshAccount() {
    const response = await sendAuthMessage("AUTH_STATUS");
    if (!response.ok) {
        showAccountStatus(response.error ?? "Could not load the account status.", "error");
    }
    renderAccount(response);
}
function setButtonBusy(id, busy, busyLabel) {
    const button = document.getElementById(id);
    if (!button) {
        return;
    }
    const label = button.querySelector("span") ?? button;
    if (busy) {
        button.dataset.label = label.textContent ?? "";
        label.textContent = busyLabel;
    }
    else if (button.dataset.label !== undefined) {
        label.textContent = button.dataset.label;
    }
    button.disabled = busy;
}
async function signIn() {
    showAccountStatus("", null);
    setButtonBusy("sign-in-button", true, "Signing in…");
    try {
        const response = await sendAuthMessage("AUTH_SIGN_IN");
        if (!response.ok) {
            // A closed Google window is not an error worth a red message.
            showAccountStatus(response.errorKind === "cancelled"
                ? "Sign-in was cancelled."
                : response.error ?? "Sign-in failed.", response.errorKind === "cancelled" ? null : "error");
            return;
        }
        await refreshAccount();
        showAccountStatus("Signed in.", "success");
    }
    finally {
        setButtonBusy("sign-in-button", false, "");
    }
}
async function signOut() {
    showAccountStatus("", null);
    setButtonBusy("sign-out-button", true, "Signing out…");
    try {
        const response = await sendAuthMessage("AUTH_SIGN_OUT");
        if (!response.ok) {
            showAccountStatus(response.error ?? "Sign-out failed.", "error");
            return;
        }
        renderAccount({ ok: true, signedIn: false });
        showAccountStatus("Signed out.", "success");
    }
    finally {
        setButtonBusy("sign-out-button", false, "");
    }
}
// Wire up the page.
document.addEventListener("DOMContentLoaded", () => {
    loadSavedKey();
    void refreshAccount();
    document.getElementById("sign-in-button")?.addEventListener("click", () => void signIn());
    document.getElementById("sign-out-button")?.addEventListener("click", () => void signOut());
    const saveButton = document.getElementById("save-button");
    const clearButton = document.getElementById("clear-button");
    const toggleButton = document.getElementById("toggle-visibility");
    const consentCheckbox = document.getElementById("privacy-consent");
    saveButton?.addEventListener("click", saveKey);
    clearButton?.addEventListener("click", clearKey);
    toggleButton?.addEventListener("click", toggleVisibility);
    consentCheckbox?.addEventListener("change", async () => {
        try {
            if (consentCheckbox.checked) {
                await chrome.storage.local.set({
                    [PRIVACY_CONSENT_STORAGE_KEY]: true,
                });
                showStatus("Privacy disclosure accepted. You can now save your API key.", "success");
                return;
            }
            await chrome.storage.local.remove([
                PRIVACY_CONSENT_STORAGE_KEY,
                API_KEY_STORAGE_KEY,
            ]);
            const input = document.getElementById("api-key-input");
            if (input) {
                input.value = "";
            }
            reflectKeyPresence(false);
            showStatus("Privacy consent withdrawn. AI features are disabled.", "error");
        }
        catch (err) {
            console.error("Error updating privacy consent:", err);
            showStatus("Error updating privacy consent.", "error");
        }
    });
});
