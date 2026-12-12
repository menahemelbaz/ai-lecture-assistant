import { formatResetTime } from "../background/errorMessages.js";

// Consent to sending lecture data through the extension's server. The
// background reads the same key and stops capture when it is removed.
const PRIVACY_CONSENT_STORAGE_KEY = "privacyConsentServerV1";

// What is still missing before the extension can be used (null: not known yet).
let isSignedIn: boolean | null = null;
let hasConsent: boolean | null = null;

// Sign-in and consent are independent; the hint names whichever is missing.
function updateSetupHint(): void {
    const hint = document.getElementById("setup-hint");

    if (!hint || isSignedIn === null || hasConsent === null) {
        return;
    }

    let text = "";

    if (!isSignedIn && !hasConsent) {
        text = "To get started, sign in with Google and accept the privacy terms below.";
    } else if (!isSignedIn) {
        text = "One more step: sign in with Google.";
    } else if (!hasConsent) {
        text = "One more step: accept the privacy terms below.";
    }

    hint.textContent = text;
    hint.hidden = text === "";
}

// ---- Privacy consent ----

function showPrivacyStatus(message: string, kind: "success" | "error" | null): void {
    showStatus("privacy-status", message, kind);
}

async function loadConsent(checkbox: HTMLInputElement): Promise<void> {
    try {
        const result = await chrome.storage.local.get(PRIVACY_CONSENT_STORAGE_KEY);
        hasConsent = result[PRIVACY_CONSENT_STORAGE_KEY] === true;
        checkbox.checked = hasConsent;
        updateSetupHint();
    } catch (err) {
        console.error("Error loading privacy consent:", err);
        showPrivacyStatus("Error loading the privacy setting.", "error");
    }
}

async function saveConsent(checkbox: HTMLInputElement): Promise<void> {
    const accepted = checkbox.checked;

    try {
        if (accepted) {
            await chrome.storage.local.set({ [PRIVACY_CONSENT_STORAGE_KEY]: true });
        } else {
            await chrome.storage.local.remove(PRIVACY_CONSENT_STORAGE_KEY);
        }

        hasConsent = accepted;
        updateSetupHint();
        showPrivacyStatus(
            accepted
                ? "Privacy terms accepted."
                : "Consent withdrawn. Any active lecture capture was stopped.",
            accepted ? "success" : null
        );
    } catch (err) {
        console.error("Error updating privacy consent:", err);
        checkbox.checked = !accepted;
        showPrivacyStatus("Error updating privacy consent.", "error");
    }
}

function showStatus(
    elementId: string,
    message: string,
    kind: "success" | "error" | null
): void {
    const status = document.getElementById(elementId);

    if (!status) {
        return;
    }

    status.textContent = message;
    status.classList.remove("success", "error");

    if (kind) {
        status.classList.add(kind);
    }
}

// ---- Account (Google sign-in for the server) ----
// The background does the sign-in and holds the session token; this page only
// sends AUTH_* messages and shows the email and today's usage.

function sendAuthMessage(
    type: "AUTH_SIGN_IN" | "AUTH_SIGN_OUT" | "AUTH_STATUS"
): Promise<AuthResponse> {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type }, (response: AuthResponse | undefined) => {
            if (chrome.runtime.lastError || !response) {
                resolve({
                    ok: false,
                    error:
                        chrome.runtime.lastError?.message ??
                        "No response from the extension.",
                });
                return;
            }

            resolve(response);
        });
    });
}

function showAccountStatus(message: string, kind: "success" | "error" | null): void {
    showStatus("account-status", message, kind);
}

function formatMinutes(seconds: number): string {
    const minutes = seconds / 60;
    return minutes < 10 ? minutes.toFixed(1).replace(/\.0$/, "") : String(Math.round(minutes));
}

function setBar(id: string, used: number, limit: number): void {
    const bar = document.getElementById(id);

    if (!bar) {
        return;
    }

    const ratio = limit > 0 ? Math.min(1, used / limit) : 1;
    bar.style.width = `${Math.round(ratio * 100)}%`;
    bar.classList.toggle("is-full", ratio >= 1);
}

function renderUsage(usage: ServerUsage | undefined, usageError: string | undefined): void {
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
        audio.textContent = `${formatMinutes(usage.audio.usedSeconds)} / ${formatMinutes(
            usage.audio.limitSeconds
        )} min`;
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
        const freeTierResetAt = formatResetTime(usage.freeTierResetsAt);
        reset.textContent = usage.freeTierPaused
            ? `The free service has reached its limit for this month. It will be available again ${
                  freeTierResetAt ?? "next month"
              }.`
            : resetAt
              ? `Resets ${resetAt} (midnight Israel time).`
              : "";
    }
}

function renderAccount(response: AuthResponse): void {
    const signedIn = response.ok && response.signedIn === true;
    isSignedIn = signedIn;
    updateSetupHint();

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

async function refreshAccount(): Promise<void> {
    const response = await sendAuthMessage("AUTH_STATUS");

    if (!response.ok) {
        showAccountStatus(response.error ?? "Could not load the account status.", "error");
    }

    renderAccount(response);
}

function setButtonBusy(id: string, busy: boolean, busyLabel: string): void {
    const button = document.getElementById(id) as HTMLButtonElement | null;

    if (!button) {
        return;
    }

    const label = button.querySelector("span") ?? button;

    if (busy) {
        button.dataset.label = label.textContent ?? "";
        label.textContent = busyLabel;
    } else if (button.dataset.label !== undefined) {
        label.textContent = button.dataset.label;
    }

    button.disabled = busy;
}

async function signIn(): Promise<void> {
    showAccountStatus("", null);
    setButtonBusy("sign-in-button", true, "Signing in…");

    try {
        const response = await sendAuthMessage("AUTH_SIGN_IN");

        if (!response.ok) {
            // A closed Google window is not an error worth a red message.
            showAccountStatus(
                response.errorKind === "cancelled"
                    ? "Sign-in was cancelled."
                    : response.error ?? "Sign-in failed.",
                response.errorKind === "cancelled" ? null : "error"
            );
            return;
        }

        await refreshAccount();
        showAccountStatus("Signed in.", "success");
    } finally {
        setButtonBusy("sign-in-button", false, "");
    }
}

async function signOut(): Promise<void> {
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
    } finally {
        setButtonBusy("sign-out-button", false, "");
    }
}

// Wire up the page (module scripts run after the document is parsed).
void refreshAccount();

document.getElementById("sign-in-button")?.addEventListener("click", () => void signIn());
document.getElementById("sign-out-button")?.addEventListener("click", () => void signOut());

const consentCheckbox = document.getElementById("privacy-consent");

if (consentCheckbox instanceof HTMLInputElement) {
    void loadConsent(consentCheckbox);
    consentCheckbox.addEventListener("change", () => void saveConsent(consentCheckbox));
}
