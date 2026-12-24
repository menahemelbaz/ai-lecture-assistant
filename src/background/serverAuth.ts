// Google sign-in for the extension's server (background service worker only).
//
// Flow: chrome.identity.launchWebAuthFlow shows Google's account picker
// (OAuth client of type "Web application", response_type=id_token, a random
// nonce). The ID token from the redirect URL's fragment is sent with the
// nonce to POST /v1/auth/google, which verifies it and returns a session
// token. The session { sessionToken, expiresAt, email } is kept in
// chrome.storage.local, which content scripts cannot read (the background
// restricts it to trusted contexts).
//
// launchWebAuthFlow is used instead of chrome.identity.getAuthToken because
// getAuthToken needs the user to be signed in to the Chrome profile itself and
// works only in Chrome; launchWebAuthFlow shows a normal Google sign-in and
// also works in Edge and Brave.
//
// Never logged: the ID token, the session token, the email.

import { GOOGLE_AUTH_URL, GOOGLE_CLIENT_ID, SERVER_BASE_URL } from "../config/server.js";
import { fingerprintToken } from "../config/tokenFingerprint.js";
import { createServerClient } from "../config/serverClient.js";
import { describeFailure } from "./errorMessages.js";

const SESSION_STORAGE_KEY = "serverSession";
const REQUEST_TIMEOUT_MS = 20000;

interface StoredSession {
  sessionToken: string;
  expiresAt: string;
  email: string;
}

type AuthResult<T> = { ok: true; data: T } | { ok: false; errorKind: AuthErrorKind; error: string };

function fail(
  errorKind: AuthErrorKind,
  error: string,
): { ok: false; errorKind: AuthErrorKind; error: string } {
  return { ok: false, errorKind, error };
}

/** 32 random bytes, base64url without padding. */
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function isStoredSession(value: unknown): value is StoredSession {
  const v = value as StoredSession | null;
  return (
    !!v &&
    typeof v.sessionToken === "string" &&
    typeof v.expiresAt === "string" &&
    typeof v.email === "string"
  );
}

/**
 * Serializes writes to the stored session, so "clear it if it is still this
 * token" cannot interleave with a new sign-in.
 */
let sessionWrites: Promise<void> = Promise.resolve();

function runSessionWrite(write: () => Promise<void>): Promise<void> {
  const result = sessionWrites.then(write);
  sessionWrites = result.catch(() => {});
  return result;
}

async function readStoredSession(): Promise<StoredSession | null> {
  const result = await chrome.storage.local.get(SESSION_STORAGE_KEY);
  const session = result[SESSION_STORAGE_KEY];

  return isStoredSession(session) ? session : null;
}

function saveSession(session: StoredSession): Promise<void> {
  return runSessionWrite(() => chrome.storage.local.set({ [SESSION_STORAGE_KEY]: session }));
}

/**
 * Clears the session only if it still holds this token: a late 401 for an old
 * token must not erase a newer sign-in.
 */
function clearSessionIfToken(token: string): Promise<void> {
  return runSessionWrite(async () => {
    if ((await readStoredSession())?.sessionToken === token) {
      await chrome.storage.local.remove(SESSION_STORAGE_KEY);
    }
  });
}

/** The same for the offscreen document, which reports only the token's hash. */
async function clearSessionIfFingerprint(fingerprint: string): Promise<void> {
  const session = await readStoredSession();

  if (session && (await fingerprintToken(session.sessionToken)) === fingerprint) {
    await clearSessionIfToken(session.sessionToken);
  }
}

/** The stored session, or null when there is none or it has expired. */
async function getSession(): Promise<StoredSession | null> {
  const session = await readStoredSession();

  if (!session) {
    return null;
  }

  const expiresAt = Date.parse(session.expiresAt);

  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await clearSessionIfToken(session.sessionToken);
    return null;
  }

  return session;
}

/**
 * fetch to the server with a timeout. Network failures and timeouts resolve
 * to null instead of throwing.
 */
async function serverFetch(path: string, init: RequestInit): Promise<Response | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(SERVER_BASE_URL + path, { ...init, signal: controller.signal });
  } catch (err) {
    console.warn("Server request failed:", path, (err as Error).name);
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/** chrome.identity reports a closed window as an error with a message only. */
function describeWebAuthFlowError(err: unknown): { errorKind: AuthErrorKind; error: string } {
  const message = err instanceof Error ? err.message : String(err);

  if (/did not approve|cancel|closed/i.test(message)) {
    return { errorKind: "cancelled", error: "ההתחברות בוטלה." };
  }

  if (/could not be loaded|network|offline/i.test(message)) {
    return {
      errorKind: "network",
      error: "לא ניתן להגיע ל-Google. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.",
    };
  }

  return { errorKind: "google_error", error: "ההתחברות עם Google נכשלה. אפשר לנסות שוב." };
}

/** Opens Google's sign-in and returns the ID token from the redirect URL. */
async function getGoogleIdToken(nonce: string): Promise<AuthResult<string>> {
  const state = randomToken();
  const url = new URL(GOOGLE_AUTH_URL);

  url.search = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    response_type: "id_token",
    redirect_uri: chrome.identity.getRedirectURL(),
    scope: "openid email profile",
    nonce,
    state,
    prompt: "select_account",
  }).toString();

  let redirect: string | undefined;

  try {
    redirect = await chrome.identity.launchWebAuthFlow({
      url: url.toString(),
      interactive: true,
    });
  } catch (err) {
    const { errorKind, error } = describeWebAuthFlowError(err);
    return fail(errorKind, error);
  }

  if (!redirect) {
    return fail("cancelled", "ההתחברות בוטלה.");
  }

  // The implicit flow returns its values in the URL fragment.
  const params = new URLSearchParams(new URL(redirect).hash.slice(1));
  const googleError = params.get("error");

  if (googleError === "access_denied") {
    return fail("cancelled", "ההתחברות בוטלה.");
  }

  if (googleError) {
    return fail("google_error", `ההתחברות עם Google נכשלה (${googleError}).`);
  }

  if (params.get("state") !== state) {
    return fail("google_error", "התקבלה תשובה לא צפויה מ-Google.");
  }

  const idToken = params.get("id_token");

  if (!idToken) {
    return fail("google_error", "לא התקבל אישור התחברות מ-Google.");
  }

  return { ok: true, data: idToken };
}

async function signIn(): Promise<AuthResponse> {
  const nonce = randomToken();
  const google = await getGoogleIdToken(nonce);

  if (!google.ok) {
    return { ok: false, errorKind: google.errorKind, error: google.error };
  }

  const response = await serverFetch("/v1/auth/google", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken: google.data, nonce }),
  });

  if (!response) {
    return fail("network", "לא ניתן להגיע לשרת. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.");
  }

  const body = (await response.json().catch(() => null)) as
    (Partial<StoredSession> & { ok?: boolean; errorKind?: string }) | null;

  if (!response.ok || !body?.ok) {
    if (body?.errorKind === "invalid_google_token") {
      return fail(
        "invalid_google_token",
        "לא ניתן היה לאמת את ההתחברות עם Google. אפשר לנסות שוב.",
      );
    }

    if (response.status === 503) {
      return fail("server_busy", "השרת עמוס כרגע. אפשר לנסות שוב בעוד זמן קצר.");
    }

    return fail("server_error", `ההתחברות נכשלה (קוד שגיאה ${response.status}).`);
  }

  const session = {
    sessionToken: body.sessionToken,
    expiresAt: body.expiresAt,
    email: body.email,
  };

  if (!isStoredSession(session)) {
    return fail("server_error", "התקבלה תשובה לא צפויה מהשרת בזמן ההתחברות.");
  }

  await saveSession(session);

  return { ok: true, signedIn: true, email: session.email };
}

/** Ends the session on the server (best effort), then forgets it locally. */
async function signOut(): Promise<AuthResponse> {
  const session = await getSession();

  if (session) {
    const response = await serverFetch("/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${session.sessionToken}` },
    });

    if (!response || (!response.ok && response.status !== 401)) {
      // Local sign-out still happens; the server session expires on its own.
      console.warn("Server logout did not complete; signing out locally.");
    }

    await clearSessionIfToken(session.sessionToken);
  }

  return { ok: true, signedIn: false };
}

/**
 * Deletes the account on the server (DELETE /v1/account), then forgets the
 * session locally. On failure the session is kept so the user can try again;
 * a 401 means the server no longer knows the session, so the user is treated
 * as signed out. Never retried automatically.
 */
async function deleteAccount(): Promise<AuthResponse> {
  const session = await getSession();

  if (!session) {
    return { ok: true, signedIn: false };
  }

  // Bound to this session's token, so a sign-in meanwhile is not affected.
  const client = createServerClient({
    getToken: async () => session.sessionToken,
    onRejected: clearSessionIfToken,
  });
  const result = await client.deleteAccount();

  if (!result.ok && result.errorKind !== "not_signed_in") {
    const errorKind: AuthErrorKind =
      result.errorKind === "network"
        ? "network"
        : result.errorKind === "service_busy" || result.errorKind === "rate_limited"
          ? "server_busy"
          : "server_error";

    return {
      ok: false,
      errorKind,
      error: `החשבון לא נמחק. ${describeFailure(result)}`,
    };
  }

  await clearSessionIfToken(session.sessionToken);

  return { ok: true, signedIn: false };
}

/** Sign-in state plus today's usage from GET /v1/usage. */
async function getStatus(): Promise<AuthResponse> {
  const session = await getSession();

  if (!session) {
    return { ok: true, signedIn: false };
  }

  const response = await serverFetch("/v1/usage", {
    method: "GET",
    headers: { Authorization: `Bearer ${session.sessionToken}` },
  });

  if (!response) {
    return {
      ok: true,
      signedIn: true,
      email: session.email,
      usageError: "לא ניתן להגיע לשרת כדי לטעון את השימוש היומי.",
    };
  }

  // The server no longer knows the session (signed out elsewhere, expired,
  // or removed): treat the user as signed out.
  if (response.status === 401) {
    await clearSessionIfToken(session.sessionToken);
    return { ok: true, signedIn: false };
  }

  const body = (await response.json().catch(() => null)) as (ServerUsage & { ok?: boolean }) | null;

  if (!response.ok || !body?.ok) {
    return {
      ok: true,
      signedIn: true,
      email: session.email,
      usageError: `לא ניתן לטעון את השימוש היומי (קוד שגיאה ${response.status}).`,
    };
  }

  const { ok: _ok, ...usage } = body;

  return { ok: true, signedIn: true, email: session.email, usage };
}

export const ServerAuth = {
  signIn,
  signOut,
  deleteAccount,
  getSession,
  getStatus,
  clearSessionIfToken,
  clearSessionIfFingerprint,
};
