// Provider interfaces the routes depend on. The OpenAI implementation lives in
// openai.ts; tests pass fakes. Keeping transcription behind its own interface
// lets us swap in another speech-to-text provider (e.g. a self-hosted
// ivrit.ai model) by configuration, without touching the extension.

export type AiErrorKind =
    // OpenAI rate-limited or out of quota on the server's own account.
    | "rate_limited"
    // OpenAI did not answer in time.
    | "timeout"
    // Any other upstream failure (network, 5xx, rejected request, bad output).
    | "upstream_failed";

export type AiResult<T> =
    | { ok: true; data: T }
    | { ok: false; errorKind: AiErrorKind; error: string };

export interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

export interface ChatRequest {
    messages: ChatMessage[];
    reasoningEffort: "none" | "low" | "medium" | "high";
    maxCompletionTokens: number;
    json?: boolean;
    // Sent as OpenAI's `prompt_cache_key`: requests with the same key are
    // routed together, which improves cache hits on a shared prompt prefix.
    cacheKey?: string;
}

// Token counts reported by OpenAI, logged so real costs can be measured.
export interface ChatUsage {
    promptTokens: number;
    cachedPromptTokens: number;
    completionTokens: number;
    reasoningTokens: number;
}

export interface ChatProvider {
    readonly model: string;
    complete(
        request: ChatRequest
    ): Promise<AiResult<{ text: string; usage: ChatUsage | null }>>;
}

export interface TranscriptionProvider {
    readonly model: string;
    transcribe(wav: Buffer): Promise<AiResult<{ text: string }>>;
}

export interface AiProviders {
    chat: ChatProvider;
    transcription: TranscriptionProvider;
}
