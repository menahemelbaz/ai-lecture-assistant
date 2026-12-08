// Verifies Google ID tokens locally (no call to Google per sign-in): the
// signature against Google's published keys (JWKS, fetched and cached by
// jose), then issuer, audience, expiry, email_verified and the nonce.
//
// The key source is injected: production uses Google's remote JWKS, tests a
// locally generated key pair, so tests never call Google.

import { timingSafeEqual } from "node:crypto";
import {
    createRemoteJWKSet,
    errors as joseErrors,
    jwtVerify,
    type JWTVerifyGetKey,
} from "jose";

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

// Small leeway for clock differences between Google and this server.
const CLOCK_TOLERANCE_SECONDS = 30;

export interface GoogleIdentity {
    // Stable Google account id ("sub").
    sub: string;
    email: string;
}

// `reason` is for the server log only (never the token itself).
// `unavailable`: Google's keys could not be fetched; our problem, not the
// user's token, so the route answers 503 rather than 401.
export type GoogleVerifyResult =
    | { ok: true; identity: GoogleIdentity }
    | { ok: false; reason: string; unavailable?: boolean };

export interface GoogleTokenVerifier {
    verify(idToken: string, nonce: string): Promise<GoogleVerifyResult>;
}

function sameString(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

function describeError(err: unknown): { reason: string; unavailable?: boolean } {
    if (err instanceof joseErrors.JWTExpired) {
        return { reason: "expired" };
    }

    if (err instanceof joseErrors.JWTClaimValidationFailed) {
        return { reason: `claim_${err.claim}` };
    }

    if (err instanceof joseErrors.JWSSignatureVerificationFailed) {
        return { reason: "bad_signature" };
    }

    if (err instanceof joseErrors.JWKSNoMatchingKey) {
        return { reason: "unknown_key" };
    }

    // ERR_JOSE_GENERIC: jose's error for a non-200 JWKS response.
    if (
        err instanceof joseErrors.JWKSTimeout ||
        err instanceof joseErrors.JWKSInvalid ||
        (err instanceof joseErrors.JOSEError && err.code === "ERR_JOSE_GENERIC")
    ) {
        return { reason: "jwks_unavailable", unavailable: true };
    }

    if (err instanceof joseErrors.JOSEError) {
        return { reason: `jose_${err.code}` };
    }

    // Not a token problem (e.g. network failure fetching the JWKS).
    return { reason: "jwks_unavailable", unavailable: true };
}

export function createGoogleTokenVerifier(options: {
    clientId: string;
    // Defaults to Google's remote JWKS (cached by jose).
    keys?: JWTVerifyGetKey;
    // Clock for expiry checks; tests pass a fixed one.
    now?: () => Date;
}): GoogleTokenVerifier {
    const keys = options.keys ?? createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
    const now = options.now ?? (() => new Date());

    return {
        async verify(idToken, nonce) {
            let payload;

            try {
                ({ payload } = await jwtVerify(idToken, keys, {
                    issuer: GOOGLE_ISSUERS,
                    audience: options.clientId,
                    algorithms: ["RS256"],
                    requiredClaims: ["exp", "iat", "sub"],
                    clockTolerance: CLOCK_TOLERANCE_SECONDS,
                    currentDate: now(),
                }));
            } catch (err) {
                return { ok: false, ...describeError(err) };
            }

            if (payload.email_verified !== true) {
                return { ok: false, reason: "email_not_verified" };
            }

            if (typeof payload.nonce !== "string" || !sameString(payload.nonce, nonce)) {
                return { ok: false, reason: "nonce_mismatch" };
            }

            if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 255) {
                return { ok: false, reason: "bad_sub" };
            }

            if (typeof payload.email !== "string" || payload.email.length > 320) {
                return { ok: false, reason: "bad_email" };
            }

            return { ok: true, identity: { sub: payload.sub, email: payload.email } };
        },
    };
}
