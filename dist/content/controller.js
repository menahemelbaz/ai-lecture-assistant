"use strict";
// Side panels (chat, practice quiz, lecture summary) injected next to the
// floating main button. Only one panel is open at a time.
const PANEL_MARGIN = 12;
const PANEL_BUTTON_GAP = 16;
const PANEL_DRAG_THRESHOLD = 4;
const PANEL_IDS = ["lecture-chat-panel", "lecture-quiz-panel", "lecture-summary-panel"];
/** Number of questions in one practice set. */
const QUIZ_SET_SIZE = 5;
/** Starter questions shown on the empty chat screen. */
const CHAT_SUGGESTIONS = [
    { icon: "list", text: "אפשר סיכום של מה שנאמר עד עכשיו?" },
    { icon: "bulb", text: "אפשר הסבר על המושג האחרון?" },
    { icon: "star", text: "אפשר לתת דוגמה?" },
];
let quizSession = null;
/** Incremented on every quiz screen change so late responses are ignored. */
let quizRequestToken = 0;
/**
 * Whether topics are loading or on screen. Every topics request costs an AI
 * action, so reopening the panel must not send another one.
 */
let quizTopicsActive = false;
/** The last generated summary, kept while its panel exists. */
let cachedSummary = null;
let summaryRequestPending = false;
/**
 * Incremented when the lecture or the panel changes, so a late summary of the
 * previous lecture is ignored.
 */
let summaryRequestToken = 0;
/** Whether the lecture video is currently playing (drives the status pills). */
let lecturePlaying = false;
/** Capture is paused although a video may play: it is a different lecture. */
let captureHeld = false;
function getLogoUrl() {
    return chrome.runtime.getURL("images/logo.png");
}
function getPanel(id) {
    return document.getElementById(id);
}
function isPanelOpen(panel) {
    return !!panel && panel.style.display === "flex";
}
function placePanel(panel, left, top) {
    const maxLeft = Math.max(PANEL_MARGIN, window.innerWidth - panel.offsetWidth - PANEL_MARGIN);
    const maxTop = Math.max(PANEL_MARGIN, window.innerHeight - panel.offsetHeight - PANEL_MARGIN);
    panel.style.left = `${Math.min(Math.max(left, PANEL_MARGIN), maxLeft)}px`;
    panel.style.top = `${Math.min(Math.max(top, PANEL_MARGIN), maxTop)}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
}
function positionPanelBesideMainButton(panel) {
    const wrapper = document.getElementById("wrapper-main-button");
    if (!wrapper) {
        placePanel(panel, window.innerWidth - panel.offsetWidth - PANEL_MARGIN, window.innerHeight - panel.offsetHeight - PANEL_MARGIN);
        return;
    }
    const buttonRect = wrapper.getBoundingClientRect();
    const leftPosition = buttonRect.left - panel.offsetWidth - PANEL_BUTTON_GAP;
    const rightPosition = buttonRect.right + PANEL_BUTTON_GAP;
    const buttonIsOnLeft = buttonRect.left + buttonRect.width / 2 < window.innerWidth / 2;
    const canOpenOnLeft = leftPosition >= PANEL_MARGIN;
    const canOpenOnRight = rightPosition + panel.offsetWidth <= window.innerWidth - PANEL_MARGIN;
    let left;
    if (buttonIsOnLeft) {
        left = canOpenOnRight || !canOpenOnLeft ? rightPosition : leftPosition;
    }
    else {
        left = canOpenOnLeft || !canOpenOnRight ? leftPosition : rightPosition;
    }
    placePanel(panel, left, buttonRect.bottom - panel.offsetHeight);
}
function setupPanelDrag(panel) {
    const header = panel.querySelector(".la-panel-header");
    if (!header) {
        return;
    }
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let offsetX = 0;
    let offsetY = 0;
    let dragged = false;
    header.addEventListener("pointerdown", (event) => {
        const target = event.target;
        if (event.button !== 0 || target?.closest("button")) {
            return;
        }
        const rect = panel.getBoundingClientRect();
        pointerId = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        offsetX = event.clientX - rect.left;
        offsetY = event.clientY - rect.top;
        dragged = false;
        header.setPointerCapture(event.pointerId);
    });
    header.addEventListener("pointermove", (event) => {
        if (event.pointerId !== pointerId) {
            return;
        }
        if (!dragged &&
            Math.hypot(event.clientX - startX, event.clientY - startY) < PANEL_DRAG_THRESHOLD) {
            return;
        }
        dragged = true;
        panel.dataset.userPositioned = "true";
        panel.classList.add("is-dragging");
        event.preventDefault();
        placePanel(panel, event.clientX - offsetX, event.clientY - offsetY);
        BoardState.reportThrottled();
    });
    const finishDrag = (event) => {
        if (event.pointerId !== pointerId) {
            return;
        }
        if (header.hasPointerCapture(event.pointerId)) {
            header.releasePointerCapture(event.pointerId);
        }
        panel.classList.remove("is-dragging");
        pointerId = null;
        if (dragged) {
            BoardState.report();
        }
        dragged = false;
    };
    header.addEventListener("pointerup", finishDrag);
    header.addEventListener("pointercancel", finishDrag);
}
/** Builds the shared panel shell: header with the logo, scrollable body, footer. */
function createSidePanel(id, title) {
    const panel = document.createElement("div");
    panel.id = id;
    panel.className = "la-panel";
    panel.lang = "he";
    panel.setAttribute("role", "dialog");
    // Shown in the browser's top layer so page elements can never cover it.
    // "manual" keeps it open until the user closes it.
    panel.setAttribute("popover", "manual");
    panel.setAttribute("aria-label", title);
    panel.innerHTML = `
    <div class="la-panel-header">
      <img class="la-panel-logo" src="${getLogoUrl()}" alt="" draggable="false" />
      <div class="la-panel-title"></div>
      <div class="la-status" aria-live="polite">
        <span class="la-status-dot"></span>
        <span class="la-status-text"></span>
      </div>
      <button type="button" class="la-icon-button la-panel-close" aria-label="סגירה" title="סגירה">
        ${Icons.svg("close", 18)}
      </button>
    </div>
    <div class="la-panel-body"></div>
    <div class="la-panel-footer"></div>
  `;
    const titleElement = panel.querySelector(".la-panel-title");
    if (titleElement) {
        titleElement.textContent = title;
    }
    panel.querySelector(".la-panel-close")?.addEventListener("click", () => {
        closePanel(panel);
    });
    // The opening animation moves the panel a little: report where it ends up.
    panel.addEventListener("animationend", (event) => {
        if (event.target === panel) {
            BoardState.report();
        }
    });
    document.body.appendChild(panel);
    setupPanelDrag(panel);
    updateStatusElements();
    return {
        panel,
        body: panel.querySelector(".la-panel-body"),
        footer: panel.querySelector(".la-panel-footer"),
    };
}
/**
 * Opens a panel next to the main button (or where the user dragged it) and
 * closes the other panels.
 */
function showPanel(panel) {
    for (const id of PANEL_IDS) {
        const other = getPanel(id);
        if (other && other !== panel) {
            hidePanel(other);
        }
    }
    panel.style.display = "flex";
    // The top layer sits above every page element, whatever its z-index.
    if (typeof panel.showPopover === "function" && !panel.matches(":popover-open")) {
        panel.showPopover();
    }
    if (panel.dataset.userPositioned === "true") {
        const rect = panel.getBoundingClientRect();
        placePanel(panel, rect.left, rect.top);
    }
    else {
        positionPanelBesideMainButton(panel);
    }
    // Board capture must mask the panel from now on.
    BoardState.report();
}
function hidePanel(panel) {
    if (typeof panel.hidePopover === "function" && panel.matches(":popover-open")) {
        panel.hidePopover();
    }
    panel.style.display = "none";
}
/** The user closed the panel: hides it and tells board capture it is gone. */
function closePanel(panel) {
    hidePanel(panel);
    BoardState.report();
}
/**
 * Opens a panel. While board capture runs, the board is taken first, so a
 * question asked from the panel can be about the board without the panel
 * over it (waits 300 ms at most).
 */
function openPanel(panel, afterOpen) {
    void BoardState.snapshot().then(() => {
        showPanel(panel);
        afterOpen?.();
    });
}
function updateStatusElements() {
    const transcribing = lecturePlaying && !captureHeld;
    const label = transcribing ? "מתמלל" : "מושהה";
    document.querySelectorAll(".la-panel .la-status").forEach((status) => {
        status.classList.toggle("is-paused", !transcribing);
        const text = status.querySelector(".la-status-text");
        if (text) {
            text.textContent = label;
        }
    });
    document.getElementById("wrapper-main-button")?.classList.toggle("is-recording", transcribing);
}
/** Small helper for building elements with a class and optional text. */
function el(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) {
        element.textContent = text;
    }
    return element;
}
function iconElement(name, size, className = "") {
    const span = el("span", `la-icon-wrap ${className}`.trim());
    span.innerHTML = Icons.svg(name, size);
    return span;
}
function makeButton(className, label, icon) {
    const button = el("button", className);
    button.type = "button";
    const text = el("span", "", label);
    if (icon && icon.position === "start") {
        button.appendChild(iconElement(icon.name, 17));
    }
    button.appendChild(text);
    if (icon && icon.position === "end") {
        button.appendChild(iconElement(icon.name, 17));
    }
    return button;
}
function retryAction(onClick) {
    return { label: "ניסיון נוסף", icon: "retry", onClick };
}
const SIGN_IN_ACTION = {
    label: "התחברות עם Google",
    onClick: () => ContentUI.openOptionsPage(),
};
/**
 * The buttons that fit a failed request. Retrying cannot help with a used-up
 * quota. A signed-out user signs in on the options page, then retries here.
 */
function actionsForError(errorKind, retry) {
    switch (errorKind) {
        case "not_signed_in":
            return [SIGN_IN_ACTION, retryAction(retry)];
        case "quota_exceeded":
        case "free_tier_paused":
            return [];
        case "quiz_set_invalid":
            return [
                {
                    label: "תרגול חדש",
                    icon: "quiz",
                    onClick: () => Controller.loadQuizTopics(),
                },
            ];
        default:
            return [retryAction(retry)];
    }
}
function makeActionButton(action) {
    const button = makeButton("la-button la-button-secondary la-button-small", action.label, action.icon ? { name: action.icon, position: "start" } : undefined);
    button.addEventListener("click", action.onClick);
    return button;
}
/** Renders a centered loading, error or info message into a panel body. */
function renderStatus(target, kind, message, ...actions) {
    target.textContent = "";
    const box = el("div", `la-state la-state-${kind}`);
    if (kind === "loading") {
        box.appendChild(el("span", "la-spinner"));
    }
    else {
        box.appendChild(iconElement(kind === "error" ? "alert" : "bulb", 22, "la-state-icon"));
    }
    box.appendChild(el("p", "la-state-text", message));
    for (const action of actions) {
        box.appendChild(makeActionButton(action));
    }
    target.appendChild(box);
}
// ---------- Chat ----------
function renderChatWelcome(container) {
    container.querySelector(".la-chat-welcome")?.remove();
    const welcome = el("div", "la-chat-welcome");
    const hero = el("div", "la-welcome-hero");
    const heading = el("h2", "la-welcome-title", "היי! בואו ");
    heading.appendChild(el("span", "la-marker", "נלמד יחד"));
    const description = el("p", "la-welcome-text", "ההרצאה מתומללת בזמן אמת. אפשר לבקש סיכום, הסבר או דוגמה לכל דבר שנאמר בה.");
    hero.appendChild(heading);
    hero.appendChild(description);
    const suggestions = el("div", "la-suggestions");
    suggestions.appendChild(el("div", "la-section-label", "אפשר לשאול"));
    for (const suggestion of CHAT_SUGGESTIONS) {
        const button = el("button", "la-suggestion");
        button.type = "button";
        button.appendChild(iconElement(suggestion.icon, 16, "la-suggestion-icon"));
        button.appendChild(el("span", "la-suggestion-text", suggestion.text));
        button.appendChild(iconElement("chevron", 16, "la-suggestion-chevron"));
        button.addEventListener("click", () => {
            const input = document.getElementById("lecture-chat-input");
            if (input) {
                input.value = suggestion.text;
                Controller.sendChatMessage();
            }
        });
        suggestions.appendChild(button);
    }
    welcome.appendChild(hero);
    welcome.appendChild(suggestions);
    container.appendChild(welcome);
}
/** Fills an assistant card with the final answer (or an error message). */
function fillAssistantMessage(message, text, isError = false, action) {
    const content = message.querySelector(".la-answer-content");
    if (!content) {
        return;
    }
    message.classList.remove("lecture-chat-loading-message");
    message.classList.toggle("is-error", isError);
    if (isError) {
        content.textContent = text;
        if (action) {
            const row = el("div", "la-answer-actions");
            row.appendChild(makeActionButton(action));
            message.appendChild(row);
        }
        return;
    }
    Controller.renderMathInto(content, text);
    const actions = el("div", "la-answer-actions");
    const copyButton = makeButton("la-ghost-button", "העתקה", {
        name: "copy",
        position: "start",
    });
    copyButton.addEventListener("click", () => {
        const label = copyButton.querySelector("span:last-child");
        navigator.clipboard
            ?.writeText(text)
            .then(() => {
            if (label) {
                label.textContent = "הועתק";
                window.setTimeout(() => {
                    label.textContent = "העתקה";
                }, 1500);
            }
        })
            .catch(() => {
            // Clipboard access can be blocked on some pages; ignore silently.
        });
    });
    actions.appendChild(copyButton);
    message.querySelector(".la-answer-actions")?.remove();
    message.appendChild(actions);
}
// ---------- Practice quiz ----------
function getQuizBody() {
    return document.getElementById("lecture-quiz-body");
}
function getQuizFooter() {
    return document.getElementById("lecture-quiz-footer");
}
function setQuizFooter(...buttons) {
    const footer = getQuizFooter();
    if (footer) {
        footer.replaceChildren(...buttons);
    }
}
function requestQuizQuestion(session) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({
            type: "QUIZ_QUESTION",
            quizSetId: session.quizSetId,
            topic: session.topic,
            previousQuestions: [...session.previousQuestions],
        }, (response) => {
            if (chrome.runtime.lastError) {
                resolve({ ok: false, error: "שגיאת חיבור. אפשר לנסות שוב." });
                return;
            }
            resolve(response || { ok: false, error: "לא התקבלה תשובה." });
        });
    });
}
/**
 * Sends QUIZ_TOPICS, which starts a new practice set on the server. The
 * callback is skipped when the quiz screen changed in the meantime.
 */
function requestQuizTopics(loadingText, onResponse) {
    const body = getQuizBody();
    if (!body) {
        return;
    }
    quizSession = null;
    quizTopicsActive = true;
    const token = ++quizRequestToken;
    setQuizFooter();
    renderStatus(body, "loading", loadingText);
    // The board flush masks this panel only if the page reports it first.
    BoardState.report();
    chrome.runtime.sendMessage({ type: "QUIZ_TOPICS" }, (response) => {
        const failed = !!chrome.runtime.lastError;
        if (token !== quizRequestToken) {
            return;
        }
        onResponse(body, failed || !response ? { ok: false, error: "שגיאת חיבור. אפשר לנסות שוב." } : response);
    });
}
/** Shows why a practice set could not be started. Returns false when it could. */
function renderQuizStartProblem(body, response, retry) {
    if (!response.ok) {
        quizTopicsActive = false;
        renderStatus(body, "error", response.error || "שגיאה בטעינת הנושאים.", ...actionsForError(response.errorKind, retry));
        return true;
    }
    if (!response.enoughContent || !response.topics?.length || !response.quizSetId) {
        quizTopicsActive = false;
        renderStatus(body, "info", "עדיין אין מספיק תוכן מההרצאה לתרגול. אפשר להמשיך לצפות ולנסות שוב בקרוב.", retryAction(retry));
        return true;
    }
    return false;
}
/**
 * Called when the quiz panel opens: keeps an unfinished set or the topics on
 * screen, and otherwise loads what is missing.
 */
function ensureQuizContent() {
    if (quizSession) {
        if (quizSession.failed) {
            Controller.loadNextQuizQuestion();
        }
        return;
    }
    if (!quizTopicsActive) {
        Controller.loadQuizTopics();
    }
}
function buildScoreRing(correct, total) {
    const radius = 52;
    const circumference = 2 * Math.PI * radius;
    const ratio = total > 0 ? correct / total : 0;
    const ring = el("div", "la-score-ring");
    ring.setAttribute("role", "img");
    ring.setAttribute("aria-label", `ציון: ${correct} מתוך ${total}`);
    ring.innerHTML = `
    <svg width="124" height="124" viewBox="0 0 124 124" aria-hidden="true">
      <circle cx="62" cy="62" r="${radius}" fill="none" stroke="#DCE8DF" stroke-width="12"></circle>
      <circle cx="62" cy="62" r="${radius}" fill="none" stroke="#006b42" stroke-width="12"
        stroke-linecap="round" transform="rotate(-90 62 62)"
        stroke-dasharray="${(circumference * ratio).toFixed(1)} ${circumference.toFixed(1)}"></circle>
    </svg>
    <div class="la-score-value"><span class="la-score-number"></span><span class="la-score-total"></span></div>
  `;
    const number = ring.querySelector(".la-score-number");
    const totalElement = ring.querySelector(".la-score-total");
    if (number && totalElement) {
        number.textContent = String(correct);
        totalElement.textContent = `/${total}`;
    }
    return ring;
}
// ---------- Summary ----------
function getSummaryBody() {
    return document.getElementById("lecture-summary-body");
}
function setSummaryExportEnabled(enabled) {
    const exportButton = document.getElementById("lecture-summary-export");
    if (exportButton) {
        exportButton.disabled = !enabled;
    }
}
/** Offered when regenerating fails and there is nothing to retry. */
function previousSummaryAction() {
    const summary = cachedSummary;
    return summary
        ? {
            label: "הצגת הסיכום הקודם",
            icon: "summary",
            onClick: () => Controller.renderSummary(summary.html, summary.generatedAt),
        }
        : undefined;
}
/**
 * Moves punctuation that directly follows display math ("$$...$$.") inside
 * the math, so it is not left alone on its own line after the block.
 */
function attachPunctuationToDisplayMath(text) {
    return text
        .replace(/\$\$([^$]+?)\$\$[ \t]*([.,;:])/g, (_m, expr, punct) => `$$${expr.trimEnd()}${punct}$$`)
        .replace(/\\\[((?:(?!\\\])[\s\S])+?)\\\][ \t]*([.,;:])/g, (_m, expr, punct) => `\\[${expr.trimEnd()}${punct}\\]`);
}
window.Controller = {
    // ---------- Panels & status ----------
    setPlaybackState(playing) {
        lecturePlaying = playing;
        updateStatusElements();
    },
    setCaptureHeld(held) {
        captureHeld = held;
        updateStatusElements();
    },
    syncPlaybackState() {
        const video = document.querySelector("video");
        lecturePlaying = !!video && !video.paused && !video.ended;
        updateStatusElements();
    },
    repositionPanelsNearMainButton() {
        for (const id of PANEL_IDS) {
            const panel = getPanel(id);
            if (isPanelOpen(panel) && panel && panel.dataset.userPositioned !== "true") {
                positionPanelBesideMainButton(panel);
            }
        }
    },
    keepPanelsInsideViewport() {
        for (const id of PANEL_IDS) {
            const panel = getPanel(id);
            if (!panel || !isPanelOpen(panel)) {
                continue;
            }
            if (panel.dataset.userPositioned !== "true") {
                positionPanelBesideMainButton(panel);
            }
            else {
                const rect = panel.getBoundingClientRect();
                placePanel(panel, rect.left, rect.top);
            }
        }
    },
    // ---------- Chat ----------
    createChat() {
        const existingPanel = getPanel("lecture-chat-panel");
        if (existingPanel) {
            return existingPanel;
        }
        const { panel, body, footer } = createSidePanel("lecture-chat-panel", "צ'אט על ההרצאה");
        const messages = el("div", "la-chat-messages");
        messages.id = "lecture-chat-messages";
        body.appendChild(messages);
        renderChatWelcome(messages);
        footer.innerHTML = `
      <div class="la-chat-input-row">
        <input
          id="lecture-chat-input"
          type="text"
          dir="auto"
          autocomplete="off"
          placeholder="אפשר לשאול כל דבר על ההרצאה…"
          aria-label="שאלה על ההרצאה"
        />
        <button
          id="lecture-chat-send"
          type="button"
          class="la-send-button"
          title="שליחת השאלה"
          aria-label="שליחת השאלה"
        >
          ${Icons.svg("send", 18)}
        </button>
      </div>
      <div class="la-disclaimer">ה-AI עלול לטעות. כדאי לבדוק מידע חשוב.</div>
    `;
        const sendButton = document.getElementById("lecture-chat-send");
        const input = document.getElementById("lecture-chat-input");
        sendButton.addEventListener("click", () => {
            Controller.sendChatMessage();
        });
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.isComposing) {
                Controller.sendChatMessage();
            }
        });
        // Restore saved messages after the chat panel is created.
        Controller.restoreChatHistory();
        return panel;
    },
    // Restores saved exchanges once per panel to prevent duplicate messages.
    restoreChatHistory() {
        const messagesContainer = document.getElementById("lecture-chat-messages");
        if (!messagesContainer) {
            return;
        }
        // The data flag prevents duplicate rendering during repeated panel access.
        if (messagesContainer.dataset.restored === "true") {
            return;
        }
        messagesContainer.dataset.restored = "true";
        chrome.runtime.sendMessage({ type: "GET_CHAT_HISTORY" }, (response) => {
            if (chrome.runtime.lastError) {
                return;
            }
            if (!response?.ok || !Array.isArray(response.history)) {
                return;
            }
            for (const exchange of response.history) {
                Controller.addChatMessage(exchange.question, "user");
                Controller.addChatMessage(exchange.answer, "assistant");
            }
        });
    },
    // Clears session UI that remains mounted during single-page navigation.
    clearChatMessages() {
        const messagesContainer = document.getElementById("lecture-chat-messages");
        const input = document.getElementById("lecture-chat-input");
        if (messagesContainer) {
            messagesContainer.replaceChildren();
            messagesContainer.dataset.restored = "true";
            messagesContainer.scrollTop = 0;
            renderChatWelcome(messagesContainer);
        }
        if (input) {
            input.value = "";
        }
        // A new session also invalidates the practice set and the summary. They are
        // not reloaded automatically because each costs an AI action.
        quizSession = null;
        quizTopicsActive = false;
        quizRequestToken += 1;
        cachedSummary = null;
        summaryRequestPending = false;
        summaryRequestToken += 1;
        const quizBody = getQuizBody();
        if (quizBody) {
            setQuizFooter();
            renderStatus(quizBody, "info", "התחילה הרצאה חדשה.", {
                label: "התחלת תרגול",
                icon: "quiz",
                onClick: () => Controller.loadQuizTopics(),
            });
        }
        const summaryBody = getSummaryBody();
        if (summaryBody) {
            setSummaryExportEnabled(false);
            renderStatus(summaryBody, "info", "התחילה הרצאה חדשה.", {
                label: "יצירת סיכום",
                icon: "list",
                onClick: () => Controller.generateSummary(),
            });
        }
    },
    toggleChatPanel() {
        const panel = Controller.createChat();
        if (isPanelOpen(panel)) {
            closePanel(panel);
            return;
        }
        openPanel(panel, () => {
            document.getElementById("lecture-chat-input")?.focus();
        });
    },
    addChatMessage(text, sender) {
        const messagesContainer = document.getElementById("lecture-chat-messages");
        if (!messagesContainer) {
            return null;
        }
        messagesContainer.querySelector(".la-chat-welcome")?.remove();
        const message = el("div", `lecture-chat-message ${sender}`);
        if (sender === "user") {
            message.dir = getTextDirection(text);
            message.textContent = text;
        }
        else {
            const header = el("div", "la-answer-header");
            header.appendChild(iconElement("chat", 14, "la-answer-badge"));
            header.appendChild(el("span", "la-answer-label", "על סמך ההרצאה"));
            const content = el("div", "la-answer-content");
            message.appendChild(header);
            message.appendChild(content);
            if (text) {
                fillAssistantMessage(message, text);
            }
        }
        messagesContainer.appendChild(message);
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
        return message;
    },
    sendChatMessage() {
        const input = document.getElementById("lecture-chat-input");
        if (!input) {
            return;
        }
        const question = input.value.trim();
        if (!question) {
            return;
        }
        Controller.addChatMessage(question, "user");
        input.value = "";
        const loadingMessage = Controller.addChatMessage("", "assistant");
        if (loadingMessage) {
            loadingMessage.classList.add("lecture-chat-loading-message");
            const content = loadingMessage.querySelector(".la-answer-content");
            if (content) {
                content.innerHTML = `
          <span class="lecture-chat-loading-dots" aria-label="חושב...">
            <span></span><span></span><span></span>
          </span>
        `;
            }
        }
        // The board flush masks this panel only if the page reports it first.
        BoardState.report();
        chrome.runtime.sendMessage({
            type: "ASK_LECTURE",
            question,
        }, (response) => {
            if (chrome.runtime.lastError) {
                if (loadingMessage) {
                    fillAssistantMessage(loadingMessage, "שגיאת חיבור. אפשר לנסות שוב.", true);
                }
                return;
            }
            if (!response?.ok) {
                if (loadingMessage) {
                    fillAssistantMessage(loadingMessage, response?.error || "שגיאה בקבלת תשובה מהשרת.", true, response?.errorKind === "not_signed_in" ? SIGN_IN_ACTION : undefined);
                }
                return;
            }
            const answer = response.answer || "לא התקבלה תשובה מהשרת.";
            if (loadingMessage) {
                fillAssistantMessage(loadingMessage, answer, !response.answer);
            }
            const messagesContainer = document.getElementById("lecture-chat-messages");
            if (messagesContainer) {
                messagesContainer.scrollTop = messagesContainer.scrollHeight;
            }
            // A detached message means the lecture changed or ended while waiting:
            // the answer must not be saved to another lecture's history.
            if (response.answer && loadingMessage?.isConnected) {
                chrome.runtime.sendMessage({
                    type: "SAVE_CHAT_MESSAGE",
                    question,
                    answer: response.answer,
                }, () => {
                    void chrome.runtime.lastError;
                });
            }
        });
    },
    // ---------- Practice quiz ----------
    createQuizPanel() {
        const existingPanel = getPanel("lecture-quiz-panel");
        if (existingPanel) {
            return existingPanel;
        }
        // A fresh panel means a fresh session: drop any unfinished practice set.
        quizSession = null;
        quizTopicsActive = false;
        quizRequestToken += 1;
        const { panel, body, footer } = createSidePanel("lecture-quiz-panel", "תרגול");
        const quizBody = el("div", "la-quiz-body");
        quizBody.id = "lecture-quiz-body";
        body.appendChild(quizBody);
        footer.id = "lecture-quiz-footer";
        footer.classList.add("la-footer-actions");
        return panel;
    },
    toggleQuizPanel() {
        const panel = Controller.createQuizPanel();
        if (isPanelOpen(panel)) {
            closePanel(panel);
            return;
        }
        openPanel(panel, ensureQuizContent);
    },
    openQuizPanel() {
        const panel = Controller.createQuizPanel();
        openPanel(panel, ensureQuizContent);
    },
    setQuizStatus(text) {
        const body = getQuizBody();
        if (body) {
            renderStatus(body, "info", text);
        }
    },
    loadQuizTopics() {
        requestQuizTopics("מחפש נושאים מההרצאה…", (body, response) => {
            if (renderQuizStartProblem(body, response, () => Controller.loadQuizTopics())) {
                return;
            }
            Controller.renderQuizTopics(response.topics || [], response.quizSetId || "");
        });
    },
    renderQuizTopics(topics, quizSetId) {
        const body = getQuizBody();
        if (!body) {
            return;
        }
        body.textContent = "";
        setQuizFooter();
        const intro = el("div", "la-quiz-intro");
        intro.appendChild(el("h2", "la-quiz-title", "בחירת נושא"));
        intro.appendChild(el("p", "la-quiz-subtitle", `${QUIZ_SET_SIZE} שאלות על סמך מה שנלמד בהרצאה.`));
        body.appendChild(intro);
        const list = el("div", "la-topic-list");
        for (const topic of topics) {
            const button = el("button", "la-suggestion la-topic");
            button.type = "button";
            button.appendChild(iconElement("quiz", 16, "la-suggestion-icon"));
            const label = el("span", "la-suggestion-text", topic);
            label.dir = getTextDirection(topic);
            button.appendChild(label);
            button.appendChild(iconElement("chevron", 16, "la-suggestion-chevron"));
            button.addEventListener("click", () => {
                Controller.startQuizSet(topic, quizSetId);
            });
            list.appendChild(button);
        }
        body.appendChild(list);
    },
    startQuizSet(topic, quizSetId) {
        quizTopicsActive = false;
        quizSession = {
            topic,
            quizSetId,
            index: 0,
            correct: 0,
            streak: 0,
            results: [],
            previousQuestions: [],
            prefetched: null,
            failed: false,
        };
        Controller.loadNextQuizQuestion();
    },
    // More questions on the same topic. The finished set has no questions left
    // on the server, so a new set is started first (one AI action).
    startNewQuizSet(topic) {
        requestQuizTopics("מכין שאלות חדשות…", (body, response) => {
            if (renderQuizStartProblem(body, response, () => Controller.startNewQuizSet(topic))) {
                return;
            }
            Controller.startQuizSet(topic, response.quizSetId || "");
        });
    },
    async loadNextQuizQuestion() {
        const body = getQuizBody();
        const session = quizSession;
        if (!body || !session) {
            return;
        }
        const token = ++quizRequestToken;
        session.failed = false;
        setQuizFooter();
        renderStatus(body, "loading", "מכין את השאלה…");
        const pending = session.prefetched || requestQuizQuestion(session);
        session.prefetched = null;
        const response = await pending;
        if (token !== quizRequestToken || session !== quizSession) {
            return;
        }
        if (!response.ok) {
            if (response.errorKind === "quiz_set_invalid") {
                // The server will not accept this set again.
                quizSession = null;
            }
            else {
                session.failed = true;
            }
            renderStatus(body, "error", response.error || "שגיאה בהכנת השאלה.", ...actionsForError(response.errorKind, () => Controller.loadNextQuizQuestion()));
            return;
        }
        if (!response.enoughContent || !response.options?.length) {
            renderStatus(body, "info", "לא ניתן להכין שאלה בנושא הזה כרגע.", {
                label: "בחירת נושא אחר",
                onClick: () => Controller.loadQuizTopics(),
            });
            return;
        }
        Controller.renderQuizQuestion(response.question || "", response.options);
    },
    renderQuizQuestion(question, options) {
        const body = getQuizBody();
        const session = quizSession;
        if (!body || !session) {
            return;
        }
        body.textContent = "";
        setQuizFooter();
        session.previousQuestions.push(question);
        // Fetch the next question while the student thinks about this one.
        if (session.index + 1 < QUIZ_SET_SIZE) {
            session.prefetched = requestQuizQuestion(session);
        }
        const progress = el("div", "la-quiz-progress");
        const progressRow = el("div", "la-quiz-progress-row");
        progressRow.appendChild(el("span", "la-quiz-counter", `שאלה ${session.index + 1} מתוך ${QUIZ_SET_SIZE}`));
        if (session.streak >= 2) {
            const streak = el("span", "la-streak");
            streak.appendChild(iconElement("flame", 13));
            streak.appendChild(el("span", "", `${session.streak} ברצף`));
            progressRow.appendChild(streak);
        }
        const bar = el("div", "la-progress-track");
        const fill = el("div", "la-progress-fill");
        fill.style.width = `${(session.index / QUIZ_SET_SIZE) * 100}%`;
        bar.appendChild(fill);
        progress.appendChild(progressRow);
        progress.appendChild(bar);
        body.appendChild(progress);
        const card = el("div", "la-question-card");
        const topicLabel = el("div", "la-question-topic", session.topic);
        topicLabel.dir = getTextDirection(session.topic);
        const heading = el("h3", "la-question-text lecture-quiz-heading");
        Controller.renderMathInto(heading, question);
        card.appendChild(topicLabel);
        card.appendChild(heading);
        body.appendChild(card);
        const list = el("div", "la-options");
        const optionButtons = [];
        options.forEach((option, index) => {
            const button = el("button", "lecture-quiz-option");
            button.type = "button";
            const letter = el("span", "la-option-letter", "אבגד"[index] || "");
            const label = el("span", "la-option-text");
            Controller.renderMathInto(label, option.text);
            button.appendChild(letter);
            button.appendChild(label);
            button.addEventListener("click", () => {
                Controller.revealQuizAnswer(optionButtons, options, option);
            });
            optionButtons.push(button);
            list.appendChild(button);
        });
        body.appendChild(list);
        body.scrollTop = 0;
    },
    revealQuizAnswer(optionButtons, options, chosen) {
        const body = getQuizBody();
        const session = quizSession;
        if (!body || !session) {
            return;
        }
        const correctOption = options.find((option) => option.isCorrect);
        const isCorrect = chosen.isCorrect;
        optionButtons.forEach((button, index) => {
            const option = options[index];
            button.classList.add("answered");
            button.disabled = true;
            if (option.isCorrect) {
                button.classList.add("correct");
                button.appendChild(iconElement("check", 18, "la-option-mark"));
            }
            else if (option === chosen) {
                button.classList.add("incorrect");
                button.appendChild(iconElement("close", 18, "la-option-mark"));
            }
        });
        const question = session.previousQuestions[session.previousQuestions.length - 1] || "";
        session.results.push({ question, correct: isCorrect });
        session.index += 1;
        if (isCorrect) {
            session.correct += 1;
            session.streak += 1;
        }
        else {
            session.streak = 0;
        }
        const feedback = el("div", `la-feedback lecture-quiz-explanation ${isCorrect ? "is-correct" : "is-incorrect"}`);
        const title = el("div", "la-feedback-title");
        title.appendChild(iconElement(isCorrect ? "check" : "alert", 16));
        title.appendChild(el("span", "", isCorrect ? "נכון!" : "לא מדויק"));
        feedback.appendChild(title);
        const explanation = el("div", "la-feedback-text");
        Controller.renderMathInto(explanation, chosen.explanation);
        feedback.appendChild(explanation);
        if (!isCorrect && correctOption) {
            // The Hebrew label sits on its own line, because the explanation has
            // its own direction.
            const correctBlock = el("div", "la-feedback-correct");
            correctBlock.appendChild(el("div", "la-feedback-label", "התשובה הנכונה"));
            const correctExplanation = el("div", "la-feedback-text");
            Controller.renderMathInto(correctExplanation, correctOption.explanation);
            correctBlock.appendChild(correctExplanation);
            feedback.appendChild(correctBlock);
        }
        body.appendChild(feedback);
        const fill = body.querySelector(".la-progress-fill");
        if (fill) {
            fill.style.width = `${(session.index / QUIZ_SET_SIZE) * 100}%`;
        }
        const isLast = session.index >= QUIZ_SET_SIZE;
        const endButton = makeButton("la-button la-button-secondary", "סיום");
        endButton.addEventListener("click", () => {
            Controller.renderQuizResults();
        });
        const nextButton = makeButton("la-button la-button-primary lecture-quiz-btn-primary", isLast ? "לתוצאות" : "לשאלה הבאה", { name: "arrow", position: "end" });
        nextButton.addEventListener("click", () => {
            if (isLast) {
                Controller.renderQuizResults();
            }
            else {
                Controller.loadNextQuizQuestion();
            }
        });
        if (isLast) {
            setQuizFooter(nextButton);
        }
        else {
            setQuizFooter(endButton, nextButton);
        }
        feedback.scrollIntoView({ block: "nearest", behavior: "smooth" });
    },
    renderQuizResults() {
        const body = getQuizBody();
        const session = quizSession;
        if (!body || !session) {
            return;
        }
        quizRequestToken += 1;
        session.prefetched = null;
        const answered = session.results.length;
        if (answered === 0) {
            Controller.loadQuizTopics();
            return;
        }
        body.textContent = "";
        const ratio = session.correct / answered;
        const summary = el("div", "la-results-hero");
        summary.appendChild(buildScoreRing(session.correct, answered));
        const heading = el("h2", "la-quiz-title");
        if (ratio >= 0.8) {
            heading.append("עבודה ");
            heading.appendChild(el("span", "la-marker", "מצוינת!"));
        }
        else if (ratio >= 0.5) {
            heading.append("מאמץ ");
            heading.appendChild(el("span", "la-marker", "יפה!"));
        }
        else {
            heading.append("כדאי ");
            heading.appendChild(el("span", "la-marker", "להמשיך לתרגל"));
        }
        summary.appendChild(heading);
        summary.appendChild(el("p", "la-quiz-subtitle", `תשובות נכונות: ${session.correct} מתוך ${answered}.`));
        body.appendChild(summary);
        const card = el("div", "la-results-card");
        const topicLabel = el("div", "la-section-label", session.topic);
        topicLabel.dir = getTextDirection(session.topic);
        card.appendChild(topicLabel);
        session.results.forEach((result) => {
            const row = el("div", `la-result-row ${result.correct ? "is-correct" : "is-incorrect"}`);
            row.appendChild(iconElement(result.correct ? "check" : "close", 15, "la-result-mark"));
            const text = el("div", "la-result-text");
            Controller.renderMathInto(text, result.question);
            row.appendChild(text);
            card.appendChild(row);
        });
        body.appendChild(card);
        body.scrollTop = 0;
        const topic = session.topic;
        const topicsButton = makeButton("la-button la-button-secondary", "נושא אחר");
        topicsButton.addEventListener("click", () => {
            Controller.loadQuizTopics();
        });
        const againButton = makeButton("la-button la-button-primary", "שאלות חדשות", {
            name: "retry",
            position: "start",
        });
        againButton.addEventListener("click", () => {
            Controller.startNewQuizSet(topic);
        });
        setQuizFooter(topicsButton, againButton);
    },
    // ---------- Summary ----------
    createSummaryPanel() {
        const existingPanel = getPanel("lecture-summary-panel");
        if (existingPanel) {
            return existingPanel;
        }
        // A fresh panel means a fresh session: never show an older summary.
        cachedSummary = null;
        summaryRequestPending = false;
        summaryRequestToken += 1;
        const { panel, body, footer } = createSidePanel("lecture-summary-panel", "סיכום ההרצאה");
        const summaryBody = el("div", "la-summary-body");
        summaryBody.id = "lecture-summary-body";
        body.appendChild(summaryBody);
        footer.classList.add("la-footer-actions");
        const exportButton = makeButton("la-button la-button-secondary", "ייצוא ל-PDF", {
            name: "download",
            position: "start",
        });
        exportButton.id = "lecture-summary-export";
        exportButton.disabled = true;
        exportButton.addEventListener("click", () => {
            if (cachedSummary) {
                Controller.printSummaryHtml(cachedSummary.html);
            }
        });
        const practiceButton = makeButton("la-button la-button-primary", "תרגול החומר", {
            name: "arrow",
            position: "end",
        });
        practiceButton.addEventListener("click", () => {
            Controller.openQuizPanel();
        });
        footer.appendChild(exportButton);
        footer.appendChild(practiceButton);
        return panel;
    },
    toggleSummaryPanel() {
        const panel = Controller.createSummaryPanel();
        if (isPanelOpen(panel)) {
            closePanel(panel);
            return;
        }
        openPanel(panel, () => {
            if (summaryRequestPending) {
                return;
            }
            if (!cachedSummary) {
                Controller.generateSummary();
            }
            else if (!panel.querySelector(".la-summary-content")) {
                // Regenerating failed: go back to the summary we already have.
                Controller.renderSummary(cachedSummary.html, cachedSummary.generatedAt);
            }
        });
    },
    generateSummary() {
        const body = getSummaryBody();
        if (!body || summaryRequestPending) {
            return;
        }
        summaryRequestPending = true;
        const token = ++summaryRequestToken;
        setSummaryExportEnabled(false);
        renderStatus(body, "loading", "כותב את הסיכום… זה יכול לקחת עד דקה.");
        // The board flush masks this panel only if the page reports it first.
        BoardState.report();
        chrome.runtime.sendMessage({ type: "GENERATE_SUMMARY" }, (response) => {
            const failed = !!chrome.runtime.lastError;
            // The lecture or the panel changed while waiting.
            if (token !== summaryRequestToken) {
                return;
            }
            summaryRequestPending = false;
            // The panel may have been removed (session ended) while waiting.
            const currentBody = getSummaryBody();
            if (failed) {
                if (currentBody) {
                    renderStatus(currentBody, "error", "שגיאת חיבור. אפשר לנסות שוב.", retryAction(() => Controller.generateSummary()));
                }
                return;
            }
            if (!currentBody) {
                return;
            }
            if (response?.ok && response.html) {
                cachedSummary = { html: response.html, generatedAt: new Date() };
                Controller.renderSummary(cachedSummary.html, cachedSummary.generatedAt);
            }
            else {
                const actions = actionsForError(response?.errorKind, () => Controller.generateSummary());
                const previous = previousSummaryAction();
                if (actions.length === 0 && previous) {
                    actions.push(previous);
                }
                renderStatus(currentBody, "error", response?.error || "שגיאה ביצירת הסיכום.", ...actions);
            }
        });
    },
    // Shows the generated summary inside the panel. The HTML comes from
    // buildSummaryHtml, which escapes all model text before adding markup.
    renderSummary(html, generatedAt) {
        const body = getSummaryBody();
        if (!body) {
            return;
        }
        body.textContent = "";
        const toolbar = el("div", "la-summary-toolbar");
        const time = generatedAt.toLocaleTimeString("he", {
            hour: "2-digit",
            minute: "2-digit",
        });
        toolbar.appendChild(el("span", "la-summary-meta", `נוצר בשעה ${time}`));
        const regenerate = makeButton("la-ghost-button", "יצירה מחדש", {
            name: "retry",
            position: "start",
        });
        regenerate.addEventListener("click", () => {
            Controller.generateSummary();
        });
        toolbar.appendChild(regenerate);
        body.appendChild(toolbar);
        const parsed = new DOMParser().parseFromString(Controller.renderMathInHtml(html), "text/html");
        const source = parsed.querySelector(".summary-content") || parsed.body;
        const article = el("article", "la-summary-content");
        // Set by buildSummaryHtml from the whole summary.
        article.dir = source.dir;
        article.append(...Array.from(source.childNodes).map((node) => document.importNode(node, true)));
        body.appendChild(article);
        body.scrollTop = 0;
        setSummaryExportEnabled(true);
    },
    // Renders text that may contain LaTeX math into an element, and sets the
    // element's direction from the text. Plain text is inserted as textContent
    // (XSS-safe); only the math segments are handed to KaTeX, which produces its
    // own safe markup. Supports the delimiters that the model uses in practice:
    // $$...$$ and \[...\] (display), $...$ and \(...\) (inline).
    renderMathInto(target, raw) {
        target.textContent = "";
        target.dir = getTextDirection(raw);
        // Split on all four delimiter styles, keeping the delimiters so each
        // segment can be classified. [\s\S] matches across newlines for display math.
        const pattern = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
        const segments = attachPunctuationToDisplayMath(raw).split(pattern);
        // Display math renders as its own block, so the blank lines the model
        // writes around it would show up as extra empty space.
        const isDisplaySegment = (value) => !!value &&
            ((value.startsWith("$$") && value.endsWith("$$")) ||
                (value.startsWith("\\[") && value.endsWith("\\]")));
        for (let i = 0; i < segments.length; i += 1) {
            let segment = segments[i];
            if (!segment) {
                continue;
            }
            if (!isDisplaySegment(segment)) {
                if (isDisplaySegment(segments[i - 1])) {
                    segment = segment.replace(/^\s*\n/, "");
                }
                if (isDisplaySegment(segments[i + 1])) {
                    segment = segment.replace(/\n\s*$/, "");
                }
                if (!segment) {
                    continue;
                }
            }
            let expression = null;
            let isDisplay = false;
            if (segment.startsWith("$$") && segment.endsWith("$$")) {
                expression = segment.slice(2, -2);
                isDisplay = true;
            }
            else if (segment.startsWith("\\[") && segment.endsWith("\\]")) {
                expression = segment.slice(2, -2);
                isDisplay = true;
            }
            else if (segment.startsWith("\\(") && segment.endsWith("\\)")) {
                expression = segment.slice(2, -2);
                isDisplay = false;
            }
            else if (segment.startsWith("$") && segment.endsWith("$") && segment.length > 2) {
                expression = segment.slice(1, -1);
                isDisplay = false;
            }
            if (expression !== null) {
                const span = document.createElement("span");
                span.dir = "ltr";
                try {
                    span.innerHTML = katex.renderToString(expression, {
                        displayMode: isDisplay,
                        throwOnError: false,
                    });
                }
                catch {
                    // If KaTeX fails, fall back to the raw text safely.
                    span.textContent = segment;
                }
                target.appendChild(span);
            }
            else {
                // Plain text stays text nodes — never parsed as HTML. Markdown-style
                // **bold** runs become <strong> elements built from text.
                const parts = segment.split(/\*\*([^*\n]+)\*\*/g);
                parts.forEach((part, index) => {
                    if (!part) {
                        return;
                    }
                    if (index % 2 === 1) {
                        target.appendChild(el("strong", "la-strong", part));
                    }
                    else {
                        target.appendChild(document.createTextNode(part));
                    }
                });
            }
        }
    },
    // Renders every math expression inside an HTML string to KaTeX markup, for the
    // printable summary. The summary HTML was escaped upstream, so the characters
    // inside each expression are unescaped before being handed to KaTeX (which
    // needs raw <, >, & to parse LaTeX correctly).
    renderMathInHtml(html) {
        const unescape = (s) => s
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&amp;/g, "&");
        const pattern = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\))/g;
        return attachPunctuationToDisplayMath(html).replace(pattern, (match) => {
            let expression = null;
            let isDisplay = false;
            if (match.startsWith("$$") && match.endsWith("$$")) {
                expression = match.slice(2, -2);
                isDisplay = true;
            }
            else if (match.startsWith("\\[") && match.endsWith("\\]")) {
                expression = match.slice(2, -2);
                isDisplay = true;
            }
            else if (match.startsWith("\\(") && match.endsWith("\\)")) {
                expression = match.slice(2, -2);
            }
            else if (match.startsWith("$") && match.endsWith("$")) {
                expression = match.slice(1, -1);
            }
            if (expression === null) {
                return match;
            }
            try {
                return katex.renderToString(unescape(expression), {
                    displayMode: isDisplay,
                    throwOnError: false,
                });
            }
            catch {
                return match;
            }
        });
    },
    // Renders the summary's math, injects the KaTeX stylesheet (whose relative
    // font URLs resolve against the extension origin), waits for the fonts to
    // load, then prints from a hidden iframe.
    // Renders the summary's math, inlines the KaTeX stylesheet (fetched from the
    // extension and rewritten to absolute font URLs), waits for fonts, and prints.
    // The stylesheet is inlined rather than linked because an <iframe srcdoc> has
    // a null origin that blocks loading external stylesheets.
    async printSummaryHtml(html) {
        const renderedBody = Controller.renderMathInHtml(html);
        const katexCssUrl = chrome.runtime.getURL("vendor/katex/katex.min.css");
        const fontsBaseUrl = chrome.runtime.getURL("vendor/katex/fonts/");
        let styleTag = "";
        try {
            const cssResponse = await fetch(katexCssUrl);
            let cssText = await cssResponse.text();
            // KaTeX's CSS references fonts relatively (url(fonts/...)). Rewrite those
            // to absolute extension URLs so they resolve from the srcdoc iframe.
            cssText = cssText.replace(/url\((['"]?)fonts\//g, `url($1${fontsBaseUrl}`);
            styleTag = `<style>${cssText}</style>`;
        }
        catch (err) {
            console.error("Failed to load KaTeX CSS for the summary:", err);
        }
        const withKatex = renderedBody.replace("</head>", `${styleTag}\n</head>`);
        const iframe = document.createElement("iframe");
        iframe.style.position = "fixed";
        iframe.style.right = "0";
        iframe.style.bottom = "0";
        iframe.style.width = "0";
        iframe.style.height = "0";
        iframe.style.border = "0";
        iframe.setAttribute("aria-hidden", "true");
        iframe.onload = () => {
            const frameWindow = iframe.contentWindow;
            if (!frameWindow) {
                iframe.remove();
                return;
            }
            let printed = false;
            const printOnce = () => {
                if (printed) {
                    return;
                }
                printed = true;
                frameWindow.focus();
                frameWindow.print();
            };
            const frameDoc = frameWindow.document;
            if (frameDoc.fonts && frameDoc.fonts.ready) {
                frameDoc.fonts.ready.then(printOnce);
            }
            setTimeout(printOnce, 1500);
            const cleanup = () => iframe.remove();
            frameWindow.addEventListener("afterprint", cleanup);
            setTimeout(cleanup, 60000);
        };
        iframe.srcdoc = withKatex;
        document.body.appendChild(iframe);
    },
    onClick() {
        const summaryButton = document.getElementById("summary");
        const askButton = document.getElementById("questions");
        const quizButton = document.getElementById("quiz");
        summaryButton.addEventListener("click", () => {
            Buttons.closeSecondaryButtons();
            Controller.toggleSummaryPanel();
        });
        askButton.addEventListener("click", () => {
            Buttons.closeSecondaryButtons();
            Controller.toggleChatPanel();
        });
        quizButton.addEventListener("click", () => {
            Buttons.closeSecondaryButtons();
            Controller.toggleQuizPanel();
        });
    },
};
