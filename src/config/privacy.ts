// The privacy consent, shared by the background, the options page and the
// board capture switch.

/**
 * Consent to sending lecture data (tab audio, its transcript, questions and
 * pictures of the lecture video) through the extension's server. Set by the
 * options page; capture needs it, and removing it stops capture. Since 2.1.0
 * (board capture); the 2.0.0 key, privacyConsentServerV1, is removed on
 * update, so those users accept again.
 */
export const PRIVACY_CONSENT_STORAGE_KEY = "privacyConsentServerV2";

/** True if the user accepted the current privacy terms. */
export async function hasPrivacyConsent(): Promise<boolean> {
  const result = await chrome.storage.local.get(PRIVACY_CONSENT_STORAGE_KEY);

  return result[PRIVACY_CONSENT_STORAGE_KEY] === true;
}
