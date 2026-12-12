// How far into the kept part to look for a word boundary.
const MAX_BOUNDARY_SEARCH = 200;

// The server caps the transcript length. A longer lecture is sent from its end
// (the most recent part), starting at a word boundary.
export function keepRecentTranscript(transcript: string, maxChars: number): string {
    const cleaned = transcript.trim();

    if (cleaned.length <= maxChars) {
        return cleaned;
    }

    const start = cleaned.length - maxChars;
    const recent = cleaned.slice(start);

    if (/\s/.test(cleaned[start - 1])) {
        return recent.trim();
    }

    // Drop the partial first word. Text without spaces is cut as is.
    const boundary = recent.slice(0, MAX_BOUNDARY_SEARCH).search(/\s/);

    return (boundary === -1 ? recent : recent.slice(boundary)).trim();
}
