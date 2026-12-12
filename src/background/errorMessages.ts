// All user-facing wording for failed server requests, shared by chat, quiz,
// summary and the capture banner so it stays consistent.

// Reset times arrive as ISO dates and are shown in the user's time zone, in
// English like the rest of the UI. Times more than six days away (the monthly
// free-tier reset) show the date instead of the weekday.
export function formatResetTime(iso: string | undefined): string | null {
    const date = new Date(iso ?? "");

    if (Number.isNaN(date.getTime())) {
        return null;
    }

    const sixDaysMs = 6 * 24 * 60 * 60 * 1000;
    const day: Intl.DateTimeFormatOptions =
        date.getTime() - Date.now() > sixDaysMs
            ? { month: "short", day: "numeric" }
            : { weekday: "short" };

    return date.toLocaleString("en", {
        ...day,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    });
}

export const SIGN_IN_MESSAGE = "Sign in to use AI Lecture Assistant.";

type FailureDetails = Pick<
    ServerFailure,
    "errorKind" | "resetsAt" | "quota" | "retryAfterSeconds"
>;

// Shown when the server's rate limit refused a request. Ask, summary and quiz
// are never retried automatically: the user tries again.
function describeRateLimit(retryAfterSeconds: number | undefined): string {
    if (retryAfterSeconds === undefined) {
        return "Too many requests. Please wait a moment and try again.";
    }

    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    return `Too many requests. Please wait ${seconds} second${seconds === 1 ? "" : "s"} and try again.`;
}

// Chat, summary and quiz errors.
export function describeFailure(failure: FailureDetails): string {
    const reset = formatResetTime(failure.resetsAt);

    switch (failure.errorKind) {
        case "not_signed_in":
            return SIGN_IN_MESSAGE;
        case "quota_exceeded":
            return failure.quota === "audio"
                ? `You've used all of today's transcription minutes. They reset ${
                      reset ?? "at midnight Israel time"
                  }. Chat, summary and quiz still work on what was already transcribed.`
                : `You've used all of today's AI actions. They reset ${
                      reset ?? "at midnight Israel time"
                  }. Transcription continues.`;
        case "free_tier_paused":
            return `The free service has reached its limit for this month. It will be available again ${
                reset ?? "next month"
            }.`;
        case "quiz_set_invalid":
            return "This quiz is no longer available. Start a new quiz to keep practicing.";
        case "rate_limited":
            return describeRateLimit(failure.retryAfterSeconds);
        case "too_large":
            return "The lecture is too long to send in one request.";
        case "service_busy":
            return "The service is busy right now. Please try again shortly.";
        case "timeout":
            return "The request took too long. Please try again.";
        case "upstream_failed":
            return "The AI service could not answer. Please try again.";
        case "network":
            return "Could not reach the server. Check your connection and try again.";
        default:
            return "Something went wrong. Please try again.";
    }
}

// The capture banner. Audio that failed is not kept, so these say what was
// missed instead of "try again".
export function describeCaptureFailure(failure: FailureDetails): string {
    switch (failure.errorKind) {
        case "not_signed_in":
        case "quota_exceeded":
        case "free_tier_paused":
            return describeFailure(failure);
        case "network":
            return "Part of the lecture was not transcribed: the server could not be reached. Check your connection.";
        case "service_busy":
            return "Part of the lecture was not transcribed: the service is busy right now.";
        case "timeout":
            return "Part of the lecture was not transcribed: the service took too long to answer.";
        case "upstream_failed":
            return "Part of the lecture was not transcribed: the AI service could not process it.";
        case "too_large":
            return "Part of the lecture was not transcribed: the audio segment was too large.";
        case "rate_limited":
            return "Part of the lecture was not transcribed: too many requests were sent to the server in a short time.";
        default:
            return "Part of the lecture was not transcribed because of an unexpected problem.";
    }
}
