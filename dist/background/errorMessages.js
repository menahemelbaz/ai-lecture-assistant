// All user-facing wording for failed server requests, shared by chat, quiz,
// summary, the options page and the capture banner so it stays consistent.
/** Times more than six days away (the monthly reset) show the date, not the weekday. */
function isDistant(date) {
    const sixDaysMs = 6 * 24 * 60 * 60 * 1000;
    return date.getTime() - Date.now() > sixDaysMs;
}
/**
 * Reset times arrive as ISO dates and are shown in the user's time zone, in
 * Hebrew and with the "on" prefix ("ביום שישי בשעה 00:00").
 */
export function formatResetTime(iso) {
    const date = new Date(iso ?? "");
    if (Number.isNaN(date.getTime())) {
        return null;
    }
    const time = date.toLocaleTimeString("he", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    });
    const day = isDistant(date)
        ? `ב-${date.toLocaleDateString("he", { month: "long", day: "numeric" })}`
        : `ב${date.toLocaleDateString("he", { weekday: "long" })}`;
    return `${day} בשעה ${time}`;
}
export const SIGN_IN_MESSAGE = "יש להתחבר כדי להשתמש בעוזר ההרצאות.";
export const UNEXPECTED_ERROR_MESSAGE = "משהו השתבש. אפשר לנסות שוב.";
/**
 * Shown when the server's rate limit refused a request. Ask, summary and quiz
 * are never retried automatically: the user tries again.
 */
function describeRateLimit(retryAfterSeconds) {
    if (retryAfterSeconds === undefined) {
        return "נשלחו יותר מדי בקשות. אפשר לנסות שוב בעוד רגע.";
    }
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
    return `נשלחו יותר מדי בקשות. אפשר לנסות שוב בעוד ${seconds === 1 ? "שנייה" : `${seconds} שניות`}.`;
}
/** Chat, summary and quiz errors. */
export function describeFailure(failure) {
    const reset = formatResetTime(failure.resetsAt);
    switch (failure.errorKind) {
        case "not_signed_in":
            return SIGN_IN_MESSAGE;
        case "quota_exceeded":
            return failure.quota === "audio"
                ? `דקות התמלול להיום נוצלו. הן יתחדשו ${reset ?? "בחצות לפי שעון ישראל"}. הצ'אט, הסיכום והתרגול עדיין פועלים על מה שכבר תומלל.`
                : `פעולות ה-AI להיום נוצלו. הן יתחדשו ${reset ?? "בחצות לפי שעון ישראל"}. התמלול ממשיך.`;
        case "free_tier_paused":
            return `השירות החינמי הגיע למגבלה החודשית. הוא יהיה זמין שוב ${reset ?? "בחודש הבא"}.`;
        case "quiz_set_invalid":
            return "התרגול הזה כבר לא זמין. אפשר להתחיל תרגול חדש כדי להמשיך.";
        case "rate_limited":
            return describeRateLimit(failure.retryAfterSeconds);
        case "too_large":
            return "ההרצאה ארוכה מדי לשליחה בבקשה אחת.";
        case "service_busy":
            return "השירות עמוס כרגע. אפשר לנסות שוב בעוד זמן קצר.";
        case "timeout":
            return "הבקשה נמשכה יותר מדי זמן. אפשר לנסות שוב.";
        case "upstream_failed":
            return "שירות ה-AI לא הצליח לענות. אפשר לנסות שוב.";
        case "network":
            return "לא ניתן להגיע לשרת. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.";
        default:
            return UNEXPECTED_ERROR_MESSAGE;
    }
}
/**
 * The capture banner. Audio that failed is not kept, so these say what was
 * missed instead of "try again".
 */
export function describeCaptureFailure(failure) {
    switch (failure.errorKind) {
        case "not_signed_in":
        case "quota_exceeded":
        case "free_tier_paused":
            return describeFailure(failure);
        case "network":
            return "חלק מההרצאה לא תומלל: לא ניתן היה להגיע לשרת. כדאי לבדוק את החיבור לאינטרנט.";
        case "service_busy":
            return "חלק מההרצאה לא תומלל: השירות עמוס כרגע.";
        case "timeout":
            return "חלק מההרצאה לא תומלל: השירות לא ענה בזמן.";
        case "upstream_failed":
            return "חלק מההרצאה לא תומלל: שירות ה-AI לא הצליח לעבד אותו.";
        case "too_large":
            return "חלק מההרצאה לא תומלל: קטע האודיו היה גדול מדי.";
        case "rate_limited":
            return "חלק מההרצאה לא תומלל: נשלחו יותר מדי בקשות לשרת בזמן קצר.";
        default:
            return "חלק מההרצאה לא תומלל בגלל בעיה לא צפויה.";
    }
}
