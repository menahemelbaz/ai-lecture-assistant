// Global type declarations for objects shared across content-script files.

interface Window {
  Icons: {
    svg(name: string, size?: number): string;
  };

  Buttons: {
    addIconsLink(): void;
    createButton(
      iconClass: string,
      iconSize: string,
      className: string,
      id?: string,
      title?: string,
    ): HTMLButtonElement;
    createButtons(): void;
    createMainButton(): HTMLButtonElement;
    toggleSecondaryButtons(): void;
    closeSecondaryButtons(): void;
  };

  Controller: {
    setPlaybackState(playing: boolean): void;
    setCaptureHeld(held: boolean): void;
    syncPlaybackState(): void;
    repositionPanelsNearMainButton(): void;
    keepPanelsInsideViewport(): void;
    createChat(): HTMLDivElement;
    restoreChatHistory(): void;
    clearChatMessages(): void;
    toggleChatPanel(): void;
    addChatMessage(text: string, sender: "user" | "assistant"): HTMLDivElement | null;
    sendChatMessage(): void;
    createQuizPanel(): HTMLDivElement;
    toggleQuizPanel(): void;
    openQuizPanel(): void;
    setQuizStatus(text: string): void;
    loadQuizTopics(): void;
    renderQuizTopics(topics: string[], quizSetId: string): void;
    startQuizSet(topic: string, quizSetId: string): void;
    startNewQuizSet(topic: string): void;
    loadNextQuizQuestion(): Promise<void>;
    renderQuizQuestion(question: string, options: QuizOption[]): void;
    revealQuizAnswer(
      optionButtons: HTMLButtonElement[],
      options: QuizOption[],
      chosen: QuizOption,
    ): void;
    renderQuizResults(): void;
    createSummaryPanel(): HTMLDivElement;
    toggleSummaryPanel(): void;
    generateSummary(): void;
    renderSummary(html: string, generatedAt: Date): void;
    renderMathInto(target: HTMLElement, raw: string): void;
    renderMathInHtml(html: string): string;
    printSummaryHtml(html: string): Promise<void>;
    onClick(): void;
  };

  Manager: {
    setupExtension(): Promise<void>;
    continueRestoredPlayback(video: HTMLVideoElement): void;
    waitForRecordedLecture(): void;
    checkLectureChange(video: HTMLVideoElement): void;
    startRecordingOnPlay(video: HTMLVideoElement): void;
    stopRecordingOnPause(video: HTMLVideoElement): void;
  };

  /** Board capture: reports the recorded video's position and playback. */
  BoardState: {
    /** `debug`: log each masked extension UI element in the page console. */
    track(video: HTMLVideoElement, debug?: boolean): void;
    stop(): void;
    /**
     * Reports now (no-op when no video is tracked). Called right before an AI
     * request, so a panel that just opened is masked in the board flush.
     */
    report(): void;
    /** While a panel is dragged: like report(), but at most every 200 ms. */
    reportThrottled(): void;
    /**
     * Before a panel opens: lets the offscreen document take the board without
     * the panel over it. Resolves within 300 ms; at once when no video is tracked.
     */
    snapshot(): Promise<void>;
  };

  ContentUI: {
    showExtensionButtons(): void;
    hideExtensionButtons(): void;
    hasVideo(): boolean;
    showCaptureError(message: string, errorKind?: ServerErrorKind): void;
    showCaptureNotice(message: string): void;
    dismissCaptureNotice(): void;
    showSilenceNotice(message: string): void;
    dismissSilenceNotice(): void;
    openOptionsPage(): void;
  };
}

declare var Icons: Window["Icons"];
declare var Buttons: Window["Buttons"];
declare var Controller: Window["Controller"];
declare var Manager: Window["Manager"];
declare var ContentUI: Window["ContentUI"];
declare var BoardState: Window["BoardState"];

/** Defined in src/textDirection.ts, for the content scripts and the background. */
declare var getTextDirection: (text: string) => "ltr" | "rtl";
