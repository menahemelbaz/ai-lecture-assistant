import { formatResetTime } from "../background/errorMessages.js";
import { BOARD_CAPTURE_STORAGE_KEY, isBoardSwitchOn } from "../config/board.js";
import { PRIVACY_CONSENT_STORAGE_KEY } from "../config/privacy.js";
// ---- Page state (null: not known yet) ----
let isSignedIn = null;
let hasConsent = null;
/** The "Read slides and board" switch (missing in storage = on). */
let boardCaptureOn = true;
let savingBoardCapture = false;
let signingIn = false;
let signingOut = false;
/** Account deletion: the in-card confirmation is open / the request is running. */
let confirmingDelete = false;
let deletingAccount = false;
let accountEmail = "";
let accountUsage = null;
let accountUsageError = null;
/** Result of the last sign-in attempt (or status load), shown in the signed-out view. */
let signInMessage = null;
/** Result of the last failed sign-out, shown in the signed-in notice box. */
let signOutError = null;
/** Result of the last failed account deletion, shown under the confirmation. */
let deleteError = null;
function byId(id) {
    return document.getElementById(id);
}
function setText(id, text) {
    const element = byId(id);
    if (element) {
        element.textContent = text;
    }
}
// ---- Rendering ----
function formatMinutes(seconds) {
    const minutes = seconds / 60;
    return minutes < 10 ? minutes.toFixed(1).replace(/\.0$/, "") : String(Math.round(minutes));
}
function isAtLimit(used, limit) {
    return used >= limit;
}
function setMeter(barId, used, limit) {
    const bar = byId(barId);
    if (!bar) {
        return;
    }
    const ratio = limit > 0 ? Math.min(1, used / limit) : 1;
    bar.style.width = `${Math.round(ratio * 100)}%`;
    bar.closest(".meter")?.classList.toggle("is-full", isAtLimit(used, limit));
}
function renderUsage() {
    const container = byId("account-usage");
    if (!container) {
        return;
    }
    const usage = accountUsage;
    container.hidden = !usage;
    if (!usage) {
        return;
    }
    setText("usage-audio", `${formatMinutes(usage.audio.usedSeconds)} / ${formatMinutes(usage.audio.limitSeconds)} min`);
    setMeter("usage-audio-bar", usage.audio.usedSeconds, usage.audio.limitSeconds);
    setText("usage-actions", `${usage.aiActions.used} / ${usage.aiActions.limit}`);
    setMeter("usage-actions-bar", usage.aiActions.used, usage.aiActions.limit);
    const resetAt = formatResetTime(usage.resetsAt);
    setText("usage-reset", resetAt ? `Resets ${resetAt} (midnight Israel time).` : "");
}
/** The most important notice for a signed-in user, or null when all is well. */
function accountNotice() {
    if (accountUsageError) {
        return { text: accountUsageError, isWarning: false };
    }
    const usage = accountUsage;
    if (usage?.freeTierPaused) {
        return {
            text: `The free service has reached its limit for this month. It will be available again ${formatResetTime(usage.freeTierResetsAt) ?? "next month"}.`,
            isWarning: false,
        };
    }
    if (usage) {
        const audioFull = isAtLimit(usage.audio.usedSeconds, usage.audio.limitSeconds);
        const actionsFull = isAtLimit(usage.aiActions.used, usage.aiActions.limit);
        if (audioFull && actionsFull) {
            return {
                text: "Today's transcription and AI action limits are reached.",
                isWarning: true,
            };
        }
        if (audioFull) {
            return { text: "Daily transcription limit reached.", isWarning: true };
        }
        if (actionsFull) {
            return { text: "Daily AI action limit reached.", isWarning: true };
        }
    }
    if (hasConsent === false) {
        return {
            text: "Lecture capture is off until you accept the privacy terms below.",
            isWarning: true,
        };
    }
    if (signOutError) {
        return { text: signOutError, isWarning: false };
    }
    return null;
}
function renderNotice() {
    const notice = byId("account-notice");
    if (!notice) {
        return;
    }
    const current = accountNotice();
    notice.textContent = current?.text ?? "";
    notice.classList.toggle("is-warning", current?.isWarning === true);
}
/**
 * The single consent block sits first in the signed-out view and, in the
 * signed-in view, just above the board switch.
 */
function placeConsentBlock(signedIn) {
    const block = byId("consent-block");
    const signedOutView = byId("account-signed-out");
    const signedInView = byId("account-signed-in");
    const boardSetting = byId("board-setting");
    if (!block || !signedOutView || !signedInView || !boardSetting) {
        return;
    }
    if (signedIn && block.parentElement !== signedInView) {
        signedInView.insertBefore(block, boardSetting);
    }
    else if (!signedIn && block.parentElement !== signedOutView) {
        signedOutView.prepend(block);
    }
}
function render() {
    // Until the first AUTH_STATUS reply only the logo is shown.
    if (isSignedIn === null) {
        return;
    }
    const title = byId("account-title");
    if (title) {
        title.textContent = isSignedIn ? "Your account" : "Sign in to AI Lecture Assistant";
        title.hidden = false;
    }
    const signedOutView = byId("account-signed-out");
    const signedInView = byId("account-signed-in");
    if (signedOutView) {
        signedOutView.hidden = isSignedIn;
    }
    if (signedInView) {
        signedInView.hidden = !isSignedIn;
    }
    placeConsentBlock(isSignedIn);
    // Signed-out view.
    const signInButton = byId("sign-in-button");
    if (signInButton) {
        // Sign-in is only possible after consent.
        signInButton.disabled = signingIn || hasConsent !== true;
        const label = signInButton.querySelector("span");
        if (label) {
            label.textContent = signingIn ? "Signing in…" : "Sign in with Google";
        }
    }
    const message = byId("sign-in-message");
    if (message) {
        message.textContent = signInMessage?.text ?? "";
        message.classList.toggle("is-error", signInMessage?.isError === true);
    }
    // Signed-in view.
    setText("account-email", accountEmail);
    setText("account-avatar", accountEmail.charAt(0).toUpperCase());
    const signOutButton = byId("sign-out-button");
    if (signOutButton) {
        signOutButton.disabled = signingOut || deletingAccount;
        signOutButton.textContent = signingOut ? "Signing out…" : "Sign out";
    }
    renderUsage();
    renderNotice();
    renderBoardCapture();
    renderDeleteAccount();
}
/** The switch shows its stored value, but can be changed only with consent. */
function renderBoardCapture() {
    const toggle = byId("board-capture");
    if (!toggle) {
        return;
    }
    const available = hasConsent === true;
    toggle.checked = boardCaptureOn;
    toggle.disabled = !available || savingBoardCapture;
    toggle.closest(".switch-row")?.classList.toggle("is-disabled", !available);
}
function renderDeleteAccount() {
    const deleteButton = byId("delete-account-button");
    if (deleteButton) {
        deleteButton.hidden = confirmingDelete;
        deleteButton.disabled = signingOut;
    }
    const confirm = byId("delete-confirm");
    if (confirm) {
        confirm.hidden = !confirmingDelete;
    }
    const confirmButton = byId("delete-confirm-button");
    if (confirmButton) {
        confirmButton.disabled = deletingAccount;
        confirmButton.textContent = deletingAccount ? "Deleting…" : "Delete";
    }
    const cancelButton = byId("delete-cancel-button");
    if (cancelButton) {
        cancelButton.disabled = deletingAccount;
    }
    setText("delete-message", deleteError ?? "");
}
// ---- Privacy consent ----
async function loadConsent(checkbox) {
    try {
        const result = await chrome.storage.local.get(PRIVACY_CONSENT_STORAGE_KEY);
        hasConsent = result[PRIVACY_CONSENT_STORAGE_KEY] === true;
        checkbox.checked = hasConsent;
        setText("privacy-status", "");
    }
    catch (err) {
        console.error("Error loading privacy consent:", err);
        setText("privacy-status", "Error loading the privacy setting.");
    }
    render();
}
async function saveConsent(checkbox) {
    const accepted = checkbox.checked;
    try {
        if (accepted) {
            await chrome.storage.local.set({ [PRIVACY_CONSENT_STORAGE_KEY]: true });
        }
        else {
            await chrome.storage.local.remove(PRIVACY_CONSENT_STORAGE_KEY);
        }
        hasConsent = accepted;
        setText("privacy-status", "");
    }
    catch (err) {
        console.error("Error updating privacy consent:", err);
        checkbox.checked = !accepted;
        setText("privacy-status", "Error updating privacy consent.");
    }
    render();
}
// ---- Read slides and board ----
// Stored only when changed; missing means on. The background stops board
// capture at once when it is turned off.
async function loadBoardCapture() {
    try {
        const result = await chrome.storage.local.get(BOARD_CAPTURE_STORAGE_KEY);
        boardCaptureOn = isBoardSwitchOn(result[BOARD_CAPTURE_STORAGE_KEY]);
        setText("board-capture-status", "");
    }
    catch (err) {
        console.error("Error loading the board setting:", err);
        setText("board-capture-status", "Error loading this setting.");
    }
    render();
}
async function saveBoardCapture(toggle) {
    const on = toggle.checked;
    savingBoardCapture = true;
    render();
    try {
        await chrome.storage.local.set({ [BOARD_CAPTURE_STORAGE_KEY]: on });
        boardCaptureOn = on;
        setText("board-capture-status", "");
    }
    catch (err) {
        console.error("Error updating the board setting:", err);
        setText("board-capture-status", "Error updating this setting.");
    }
    finally {
        savingBoardCapture = false;
        render();
    }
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
                    error: chrome.runtime.lastError?.message ?? "No response from the extension.",
                });
                return;
            }
            resolve(response);
        });
    });
}
function applyAccount(response) {
    isSignedIn = response.ok && response.signedIn === true;
    accountEmail = isSignedIn ? (response.email ?? "") : "";
    accountUsage = isSignedIn ? (response.usage ?? null) : null;
    accountUsageError = isSignedIn && !response.usage ? (response.usageError ?? null) : null;
    if (!isSignedIn) {
        confirmingDelete = false;
        deleteError = null;
    }
}
async function refreshAccount() {
    const response = await sendAuthMessage("AUTH_STATUS");
    if (!response.ok) {
        signInMessage = {
            text: response.error ?? "Could not load the account status.",
            isError: true,
        };
    }
    applyAccount(response);
    render();
}
async function signIn() {
    if (hasConsent !== true || signingIn) {
        return;
    }
    signInMessage = null;
    signingIn = true;
    render();
    try {
        const response = await sendAuthMessage("AUTH_SIGN_IN");
        if (!response.ok) {
            // A closed Google window is not an error worth a red message.
            const cancelled = response.errorKind === "cancelled";
            signInMessage = {
                text: cancelled ? "Sign-in was cancelled." : (response.error ?? "Sign-in failed."),
                isError: !cancelled,
            };
            return;
        }
        signOutError = null;
        await refreshAccount();
    }
    finally {
        signingIn = false;
        render();
    }
}
async function signOut() {
    if (signingOut) {
        return;
    }
    signOutError = null;
    signingOut = true;
    render();
    try {
        const response = await sendAuthMessage("AUTH_SIGN_OUT");
        if (!response.ok) {
            signOutError = response.error ?? "Sign-out failed.";
            return;
        }
        signInMessage = null;
        applyAccount({ ok: true, signedIn: false });
    }
    finally {
        signingOut = false;
        render();
    }
}
// ---- Account deletion ----
// Two steps inside the card: "Delete account" opens the confirmation, whose
// "Delete" sends AUTH_DELETE_ACCOUNT. The privacy consent is left as it is.
function openDeleteConfirmation() {
    deleteError = null;
    confirmingDelete = true;
    render();
    // Cancel is the safe default for keyboard users.
    byId("delete-cancel-button")?.focus();
}
function closeDeleteConfirmation() {
    if (deletingAccount) {
        return;
    }
    deleteError = null;
    confirmingDelete = false;
    render();
    byId("delete-account-button")?.focus();
}
async function deleteAccount() {
    if (deletingAccount) {
        return;
    }
    deleteError = null;
    deletingAccount = true;
    render();
    try {
        const response = await sendAuthMessage("AUTH_DELETE_ACCOUNT");
        if (!response.ok) {
            deleteError = response.error ?? "Your account was not deleted. Please try again.";
            return;
        }
        confirmingDelete = false;
        signOutError = null;
        signInMessage = {
            text: "Your account was deleted.",
            isError: false,
        };
        applyAccount({ ok: true, signedIn: false });
    }
    finally {
        deletingAccount = false;
        render();
    }
}
// Wire up the page (module scripts run after the document is parsed).
void refreshAccount();
byId("sign-in-button")?.addEventListener("click", () => void signIn());
byId("sign-out-button")?.addEventListener("click", () => void signOut());
byId("delete-account-button")?.addEventListener("click", openDeleteConfirmation);
byId("delete-cancel-button")?.addEventListener("click", closeDeleteConfirmation);
byId("delete-confirm-button")?.addEventListener("click", () => void deleteAccount());
const consentCheckbox = byId("privacy-consent");
if (consentCheckbox instanceof HTMLInputElement) {
    void loadConsent(consentCheckbox);
    consentCheckbox.addEventListener("change", () => void saveConsent(consentCheckbox));
}
const boardCaptureToggle = byId("board-capture");
if (boardCaptureToggle instanceof HTMLInputElement) {
    void loadBoardCapture();
    boardCaptureToggle.addEventListener("change", () => void saveBoardCapture(boardCaptureToggle));
}
