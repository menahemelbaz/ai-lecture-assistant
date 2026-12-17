import { getServerLimits } from "../config/serverClient.js";
import { describeFailure } from "./errorMessages.js";
import { buildSummaryHtml } from "./summaryHtml.js";
import { TabCaptureController } from "./tabCaptureController.js";
import { keepRecentTranscript } from "./transcriptLimit.js";
/**
 * Requests the lecture summary (Markdown) and returns it as a printable HTML
 * document. The request itself runs in the offscreen document. Printing
 * happens in the content script, the only context with a usable print dialog.
 */
async function generateSummaryHtml(fullTranscript) {
    const { maxTranscriptChars } = await getServerLimits();
    const result = await TabCaptureController.requestSummary(keepRecentTranscript(fullTranscript, maxTranscriptChars));
    if (result === null) {
        return {
            ok: false,
            error: "Lecture capture is not running. Click the extension icon to start it, then generate the summary again.",
        };
    }
    if (!result.ok) {
        return {
            ok: false,
            errorKind: result.errorKind,
            error: describeFailure(result),
        };
    }
    return {
        ok: true,
        html: buildSummaryHtml(result.data),
    };
}
export const SummaryClient = {
    generateSummaryHtml,
};
