// Board capture (2.1.0): reads the slide / whiteboard / tablet content of the
// recorded video and adds it to the transcript. On only with the privacy
// consent and while the user's "Read slides and board" switch is on.

import { PRIVACY_CONSENT_STORAGE_KEY } from "./privacy.js";

/**
 * The user's "Read slides and board" switch (options page). Missing means on;
 * only `false` turns it off. Turning it off stops board capture at once (the
 * background listens for the change); turning it on applies from the next
 * capture the user starts.
 */
export const BOARD_CAPTURE_STORAGE_KEY = "boardCaptureEnabled";

/** True if the stored switch value means on (missing = on). */
export function isBoardSwitchOn(value: unknown): boolean {
  return value !== false;
}

/**
 * Board capture is allowed: privacy consent accepted and the switch on.
 * Background and options page only (the offscreen document and content
 * scripts have no access to chrome.storage.local).
 */
export async function isBoardCaptureEnabled(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get([
      PRIVACY_CONSENT_STORAGE_KEY,
      BOARD_CAPTURE_STORAGE_KEY,
    ]);

    return (
      result[PRIVACY_CONSENT_STORAGE_KEY] === true &&
      isBoardSwitchOn(result[BOARD_CAPTURE_STORAGE_KEY])
    );
  } catch {
    return false;
  }
}

/**
 * Dev only: `chrome.storage.local.set({ boardDebugFrames: true })` in the
 * service worker console logs every sent board frame as an image in the
 * offscreen console. Read when capture starts.
 */
export const BOARD_DEBUG_FRAMES_STORAGE_KEY = "boardDebugFrames";

/** Background only, like isBoardCaptureEnabled. */
export async function isBoardDebugFramesEnabled(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get(BOARD_DEBUG_FRAMES_STORAGE_KEY);

    return result[BOARD_DEBUG_FRAMES_STORAGE_KEY] === true;
  } catch {
    return false;
  }
}

/** Most extension UI rectangles a page state may carry (BoardPageState.uiRects). */
export const MAX_BOARD_UI_RECTS = 10;
