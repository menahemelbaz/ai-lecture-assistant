import { getServerLimits } from "../config/serverClient.js";
import { describeFailure } from "./errorMessages.js";
import { ServerApi } from "./serverApi.js";
import { keepRecentTranscript } from "./transcriptLimit.js";

/**
 * Checked before any audio is flushed or request is sent. Returns the error
 * response for a question over the server's limit, otherwise null.
 */
async function checkQuestion(question: string): Promise<AskLectureResponse | null> {
  const { maxQuestionChars } = await getServerLimits();

  if (question.length <= maxQuestionChars) {
    return null;
  }

  return {
    ok: false,
    errorKind: "too_large",
    error: `השאלה ארוכה מדי. אפשר לשלוח עד ${maxQuestionChars.toLocaleString("he")} תווים.`,
  };
}

async function askLecture(question: string, transcript: string): Promise<AskLectureResponse> {
  const { maxTranscriptChars } = await getServerLimits();
  const result = await ServerApi.ask(
    question,
    keepRecentTranscript(transcript, maxTranscriptChars),
  );

  if (!result.ok) {
    return {
      ok: false,
      errorKind: result.errorKind,
      error: describeFailure(result),
    };
  }

  return { ok: true, answer: result.data };
}

export const AskLectureClient = {
  checkQuestion,
  askLecture,
};
