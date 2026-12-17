// The extension's backend server and Google sign-in settings. All values are
// public (they also appear in manifest.json and in Google's sign-in URL).

/**
 * Render web service (Blueprint "lecture-assistant"). Must match the host
 * permission in manifest.json.
 */
export const SERVER_BASE_URL = "https://lecture-assistant-server.onrender.com";

/**
 * Google OAuth client of type "Web application". Its authorized redirect URI
 * is chrome.identity.getRedirectURL() for the store item ID
 * (https://cjjakhigegkmijjjjjiidgfgdnkaigei.chromiumapp.org/), which the
 * manifest "key" also gives the unpacked development build.
 */
export const GOOGLE_CLIENT_ID =
  "1053094188234-bcmjo0i892p3t6h4nmmed331bf508m4i.apps.googleusercontent.com";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
