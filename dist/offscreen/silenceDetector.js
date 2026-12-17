// Decides whether a captured audio packet is near-silent, so it can be dropped
// instead of being uploaded for transcription. Pure: no state, no messages.
/**
 * RMS level (samples in -1..1) above which a 100 ms window counts as voiced.
 * 0.003 is about -50 dBFS: far below quiet speech, so only true silence (a
 * muted player, a silent stretch) falls under it. Raise it to skip more, lower
 * it to keep more.
 */
export const SILENCE_RMS_THRESHOLD = 0.003;
/**
 * A packet with less voiced time than this is silent and is not uploaded. Kept
 * low on purpose: losing quiet speech is worse than uploading a little silence.
 */
export const MIN_VOICED_SECONDS = 0.3;
/** Length of one measuring window. */
const WINDOW_SECONDS = 0.1;
/** Splits the packet into 100 ms windows and adds up the voiced time. */
export function measureSilence(packet, sampleRate) {
    const windowSamples = Math.max(1, Math.round(sampleRate * WINDOW_SECONDS));
    let maxWindowRms = 0;
    let voicedSamples = 0;
    let sumOfSquares = 0;
    let samplesInWindow = 0;
    const closeWindow = () => {
        const rms = Math.sqrt(sumOfSquares / samplesInWindow);
        maxWindowRms = Math.max(maxWindowRms, rms);
        if (rms > SILENCE_RMS_THRESHOLD) {
            voicedSamples += samplesInWindow;
        }
        sumOfSquares = 0;
        samplesInWindow = 0;
    };
    for (const chunk of packet.chunks) {
        for (let i = 0; i < chunk.length; i++) {
            sumOfSquares += chunk[i] * chunk[i];
            samplesInWindow += 1;
            if (samplesInWindow === windowSamples) {
                closeWindow();
            }
        }
    }
    // The last, shorter window still counts.
    if (samplesInWindow > 0) {
        closeWindow();
    }
    const voicedSeconds = voicedSamples / sampleRate;
    return {
        silent: voicedSeconds < MIN_VOICED_SECONDS,
        maxWindowRms,
        voicedSeconds,
        totalSeconds: packet.totalSamples / sampleRate,
    };
}
