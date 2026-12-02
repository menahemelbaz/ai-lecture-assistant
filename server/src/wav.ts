// Minimal WAV header parser. The server measures each audio chunk's duration
// itself, so the transcription quota can never depend on a value the client
// claims. Only the format the extension produces is accepted: uncompressed PCM,
// mono, 16-bit (see src/offscreen/wavEncoder.ts).

export interface WavInfo {
    sampleRate: number;
    channels: number;
    bitsPerSample: number;
    dataBytes: number;
    durationSeconds: number;
}

export type WavParseResult =
    | { ok: true; info: WavInfo }
    | { ok: false; error: string };

const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;

export function parseWav(buffer: Buffer): WavParseResult {
    if (buffer.length < 44) {
        return { ok: false, error: "Audio is too short to be a WAV file." };
    }

    if (
        buffer.toString("ascii", 0, 4) !== "RIFF" ||
        buffer.toString("ascii", 8, 12) !== "WAVE"
    ) {
        return { ok: false, error: "Audio is not a WAV file." };
    }

    let offset = 12;
    let format: Omit<WavInfo, "dataBytes" | "durationSeconds"> | null = null;
    let audioFormat = 0;

    // Walk the RIFF chunks until the "data" chunk; "fmt " must come before it.
    while (offset + 8 <= buffer.length) {
        const chunkId = buffer.toString("ascii", offset, offset + 4);
        const chunkSize = buffer.readUInt32LE(offset + 4);
        const bodyStart = offset + 8;

        if (chunkId === "fmt ") {
            if (chunkSize < 16 || bodyStart + 16 > buffer.length) {
                return { ok: false, error: "WAV format chunk is malformed." };
            }

            audioFormat = buffer.readUInt16LE(bodyStart);
            format = {
                channels: buffer.readUInt16LE(bodyStart + 2),
                sampleRate: buffer.readUInt32LE(bodyStart + 4),
                bitsPerSample: buffer.readUInt16LE(bodyStart + 14),
            };
        } else if (chunkId === "data") {
            if (!format) {
                return { ok: false, error: "WAV data appears before its format." };
            }

            if (audioFormat !== 1 || format.channels !== 1 || format.bitsPerSample !== 16) {
                return {
                    ok: false,
                    error: "Only mono 16-bit PCM WAV audio is supported.",
                };
            }

            if (
                format.sampleRate < MIN_SAMPLE_RATE ||
                format.sampleRate > MAX_SAMPLE_RATE
            ) {
                return { ok: false, error: "Unsupported WAV sample rate." };
            }

            // Trust the bytes actually present, not the declared size.
            const dataBytes = Math.min(chunkSize, buffer.length - bodyStart);
            const bytesPerSecond = format.sampleRate * format.channels * 2;

            return {
                ok: true,
                info: {
                    ...format,
                    dataBytes,
                    durationSeconds: dataBytes / bytesPerSecond,
                },
            };
        }

        // Chunks are word-aligned: odd sizes carry one padding byte.
        offset = bodyStart + chunkSize + (chunkSize % 2);
    }

    return { ok: false, error: "WAV file has no audio data." };
}
