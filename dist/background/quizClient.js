import { getServerLimits } from "../config/serverClient.js";
import { describeFailure } from "./errorMessages.js";
import { ServerApi } from "./serverApi.js";
import { keepRecentTranscript } from "./transcriptLimit.js";
/**
 * Starts a practice set. The server charges one AI action for the topics and
 * returns a quizSetId that covers up to five questions.
 */
async function fetchTopics(transcript) {
    const { maxTranscriptChars } = await getServerLimits();
    const result = await ServerApi.quizTopics(keepRecentTranscript(transcript, maxTranscriptChars));
    if (!result.ok) {
        return {
            ok: false,
            errorKind: result.errorKind,
            error: describeFailure(result),
        };
    }
    return { ok: true, ...result.data };
}
async function fetchQuestion(quizSetId, transcript, topic, previousQuestions) {
    const { maxTranscriptChars } = await getServerLimits();
    const result = await ServerApi.quizQuestion({
        quizSetId,
        transcript: keepRecentTranscript(transcript, maxTranscriptChars),
        topic,
        previousQuestions,
    });
    if (!result.ok) {
        return {
            ok: false,
            errorKind: result.errorKind,
            error: describeFailure(result),
        };
    }
    return { ok: true, ...result.data };
}
export const QuizClient = {
    fetchTopics,
    fetchQuestion,
};
