"use strict";
const FLOATING_BUTTON_MARGIN = 12;
const MAIN_BUTTON_DRAG_THRESHOLD = 6;
const SECONDARY_BUTTONS_SPAN = 200;
let floatingButtonGlobalListenersAttached = false;
function placeFloatingButton(wrapper, left, top) {
    const maxLeft = Math.max(FLOATING_BUTTON_MARGIN, window.innerWidth - wrapper.offsetWidth - FLOATING_BUTTON_MARGIN);
    const maxTop = Math.max(FLOATING_BUTTON_MARGIN, window.innerHeight - wrapper.offsetHeight - FLOATING_BUTTON_MARGIN);
    wrapper.style.left = `${Math.min(Math.max(left, FLOATING_BUTTON_MARGIN), maxLeft)}px`;
    wrapper.style.top = `${Math.min(Math.max(top, FLOATING_BUTTON_MARGIN), maxTop)}px`;
    wrapper.style.right = "auto";
    wrapper.style.bottom = "auto";
}
function updateSecondaryButtonsDirection(wrapper) {
    const rect = wrapper.getBoundingClientRect();
    const availableAbove = rect.bottom - FLOATING_BUTTON_MARGIN;
    const availableBelow = window.innerHeight - rect.top - FLOATING_BUTTON_MARGIN;
    const openUp = availableAbove >= SECONDARY_BUTTONS_SPAN ||
        availableAbove >= availableBelow;
    wrapper.classList.toggle("menu-up", openUp);
    wrapper.classList.toggle("menu-down", !openUp);
    // Labels sit on the side of the screen with more room, so they never clip.
    const buttonIsOnLeft = rect.left + rect.width / 2 < window.innerWidth / 2;
    wrapper.classList.toggle("labels-right", buttonIsOnLeft);
}
function attachFloatingButtonGlobalListeners() {
    if (floatingButtonGlobalListenersAttached) {
        return;
    }
    floatingButtonGlobalListenersAttached = true;
    document.addEventListener("pointerdown", (event) => {
        const wrapper = document.getElementById("wrapper-main-button");
        const target = event.target;
        if (wrapper && target && !wrapper.contains(target)) {
            Buttons.closeSecondaryButtons();
        }
    }, true);
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            Buttons.closeSecondaryButtons();
        }
    });
    window.addEventListener("resize", () => {
        const wrapper = document.getElementById("wrapper-main-button");
        if (wrapper) {
            const rect = wrapper.getBoundingClientRect();
            placeFloatingButton(wrapper, rect.left, rect.top);
            updateSecondaryButtonsDirection(wrapper);
        }
        if (typeof Controller !== "undefined") {
            Controller.keepPanelsInsideViewport();
        }
    });
}
function setupMainButtonInteraction(wrapper, mainButton) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let offsetX = 0;
    let offsetY = 0;
    let dragged = false;
    let suppressClick = false;
    mainButton.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        const rect = wrapper.getBoundingClientRect();
        pointerId = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        offsetX = event.clientX - rect.left;
        offsetY = event.clientY - rect.top;
        dragged = false;
        mainButton.setPointerCapture(event.pointerId);
    });
    mainButton.addEventListener("pointermove", (event) => {
        if (event.pointerId !== pointerId) {
            return;
        }
        if (!dragged &&
            Math.hypot(event.clientX - startX, event.clientY - startY) <
                MAIN_BUTTON_DRAG_THRESHOLD) {
            return;
        }
        dragged = true;
        wrapper.classList.add("is-dragging");
        event.preventDefault();
        placeFloatingButton(wrapper, event.clientX - offsetX, event.clientY - offsetY);
    });
    const finishDrag = (event) => {
        if (event.pointerId !== pointerId) {
            return;
        }
        if (mainButton.hasPointerCapture(event.pointerId)) {
            mainButton.releasePointerCapture(event.pointerId);
        }
        wrapper.classList.remove("is-dragging");
        if (dragged) {
            suppressClick = true;
            window.setTimeout(() => {
                suppressClick = false;
            }, 0);
            updateSecondaryButtonsDirection(wrapper);
            if (typeof Controller !== "undefined") {
                Controller.repositionPanelsNearMainButton();
            }
        }
        pointerId = null;
        dragged = false;
    };
    mainButton.addEventListener("pointerup", finishDrag);
    mainButton.addEventListener("pointercancel", finishDrag);
    mainButton.addEventListener("dragstart", (event) => {
        event.preventDefault();
    });
    mainButton.addEventListener("click", (event) => {
        if (suppressClick) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        updateSecondaryButtonsDirection(wrapper);
        Buttons.toggleSecondaryButtons();
    });
}
window.Buttons = {
    addFontsLink() {
        // Loads the UI fonts once to prevent duplicate link elements.
        const linkId = "lecture-assistant-font";
        if (document.getElementById(linkId)) {
            return;
        }
        const link = document.createElement("link");
        link.id = linkId;
        link.rel = "stylesheet";
        link.href =
            "https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;600;700&family=Rubik:wght@500;600;700&display=swap";
        document.head.appendChild(link);
    },
    // Builds one menu action: a round icon button with a text label beside it.
    createButton(iconName, id, label) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "lecture-action-button";
        button.id = id;
        button.setAttribute("aria-label", label);
        const labelElement = document.createElement("span");
        labelElement.className = "lecture-action-label";
        labelElement.textContent = label;
        const iconElement = document.createElement("span");
        iconElement.className = "lecture-action-icon";
        iconElement.innerHTML = Icons.svg(iconName, 22);
        button.appendChild(labelElement);
        button.appendChild(iconElement);
        return button;
    },
    createMainButton() {
        const mainButton = document.createElement("button");
        mainButton.type = "button";
        mainButton.className = "main-button";
        mainButton.title = "AI Lecture Assistant";
        mainButton.setAttribute("aria-label", "AI Lecture Assistant menu");
        mainButton.setAttribute("aria-controls", "secondary-buttons");
        mainButton.setAttribute("aria-expanded", "false");
        const mainLogo = document.createElement("img");
        mainLogo.src = chrome.runtime.getURL("images/logo.png");
        mainLogo.alt = "";
        mainLogo.className = "main-button-logo";
        mainLogo.draggable = false;
        // Shown instead of the logo while the menu is open.
        const closeIcon = document.createElement("span");
        closeIcon.className = "main-button-close";
        closeIcon.innerHTML = Icons.svg("close", 26);
        // Small red dot that signals an active transcription.
        const statusDot = document.createElement("span");
        statusDot.className = "main-button-status";
        statusDot.setAttribute("aria-hidden", "true");
        mainButton.appendChild(mainLogo);
        mainButton.appendChild(closeIcon);
        mainButton.appendChild(statusDot);
        return mainButton;
    },
    createButtons() {
        Buttons.addFontsLink();
        // Groups the secondary actions so the overlay can reveal them together.
        // Chat is last so it sits closest to the main button when opening upward.
        const container = document.createElement("div");
        container.id = "secondary-buttons";
        container.setAttribute("aria-hidden", "true");
        container.appendChild(Buttons.createButton("summary", "summary", "Lecture summary"));
        container.appendChild(Buttons.createButton("quiz", "quiz", "Practice quiz"));
        container.appendChild(Buttons.createButton("chat", "questions", "Chat"));
        // The wrapper combines the main trigger and secondary actions for hover behavior.
        const wrapper = document.createElement("div");
        wrapper.id = "wrapper-main-button";
        const mainButton = Buttons.createMainButton();
        wrapper.appendChild(mainButton);
        wrapper.appendChild(container);
        // Restores the original hover-out behavior after the menu was opened by click.
        wrapper.addEventListener("mouseleave", () => {
            Buttons.closeSecondaryButtons();
        });
        document.body.appendChild(wrapper);
        setupMainButtonInteraction(wrapper, mainButton);
        attachFloatingButtonGlobalListeners();
        updateSecondaryButtonsDirection(wrapper);
        Controller.syncPlaybackState();
    },
    toggleSecondaryButtons() {
        const wrapper = document.getElementById("wrapper-main-button");
        const mainButton = wrapper?.querySelector(".main-button");
        const container = document.getElementById("secondary-buttons");
        if (!wrapper || !mainButton || !container) {
            return;
        }
        const willOpen = !wrapper.classList.contains("is-open");
        wrapper.classList.toggle("is-open", willOpen);
        mainButton.setAttribute("aria-expanded", String(willOpen));
        container.setAttribute("aria-hidden", String(!willOpen));
    },
    closeSecondaryButtons() {
        const wrapper = document.getElementById("wrapper-main-button");
        const mainButton = wrapper?.querySelector(".main-button");
        const container = document.getElementById("secondary-buttons");
        if (!wrapper || !mainButton || !container) {
            return;
        }
        wrapper.classList.remove("is-open");
        mainButton.setAttribute("aria-expanded", "false");
        container.setAttribute("aria-hidden", "true");
    },
};
