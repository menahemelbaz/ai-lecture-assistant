/**
 * SHA-256 of a session token (hex). Lets the offscreen document say which
 * token was rejected without sending the token itself.
 */
export async function fingerprintToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
