// Image checks for POST /v1/board: the declared type must match the file's
// own signature (magic bytes), so only real JPEG / PNG / WebP data is sent on.

export const BOARD_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export type BoardImageType = (typeof BOARD_IMAGE_TYPES)[number];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The type the bytes actually are, or null when none of the supported ones.
export function detectImageType(bytes: Buffer): BoardImageType | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return "image/jpeg";
    }

    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return "image/png";
    }

    if (
        bytes.length >= 12 &&
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP"
    ) {
        return "image/webp";
    }

    return null;
}

// Length of the base64 text for `bytes` bytes (with padding).
export function base64Length(bytes: number): number {
    return Math.ceil(bytes / 3) * 4;
}
